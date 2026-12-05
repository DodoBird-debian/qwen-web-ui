import { button, node, toast, uid } from "../lib/dom";
import { persistenceEnabled, readCheckpoint, replaceCheckpoint } from "../storage/db";
import type { Checkpoint } from "../storage/indexeddb";

const key = "editor-draft";

export function bindDraftRecovery<T>(root: HTMLElement, editor: {
  signature: () => string;
  capture: () => Promise<T>;
  restore: (draft: T) => Promise<void>;
}) {
  let clean = editor.signature();
  let revision: string | undefined;
  let offered: Checkpoint<T> | undefined;
  let enabled = false;
  let busy = false;
  let timer: ReturnType<typeof setTimeout>;
  let writing: Promise<void> | undefined;
  let storageVersion = 0;
  let observed = clean, editRevision = 0;
  let failedSave = false;

  function show() {
    root.replaceChildren();
    root.hidden = !offered && !failedSave;
    if (!offered) {
      if (failedSave) {
        const retry = button('Retry saving draft', async () => {
          failedSave = false;
          show();
          if (enabled) queue(); else await sync().catch(reportError);
        });
        retry.disabled = !!writing || busy || !persistenceEnabled();
        root.append(node('span', '', 'The latest draft has not been saved.'), retry);
      }
      return;
    }
    const available = offered;
    const choose = (label: string, restore: boolean) => button(label, async () => {
      if (busy || offered !== available) return;
      busy = true;
      root.querySelectorAll("button").forEach(item => item.disabled = true);
      try {
        if (restore) {
          await editor.restore(available.value);
          clean = editor.signature();
        } else if (!await replaceCheckpoint(key, available.revision, undefined)) {
          await sync();
          return;
        }
        revision = restore ? available.revision : undefined;
        offered = undefined;
      } finally {
        busy = false;
        show();
        queue();
      }
    }, restore ? "button" : "text-button");
    root.append(node("span", "", "An unfinished draft is available in this browser."),
      choose("Restore draft", true), choose("Discard draft", false));
  }

  async function sync(rebase = false) {
    const version = ++storageVersion;
    enabled = false;
    offered = undefined;
    failedSave = false;
    clearTimeout(timer);
    show();
    await writing;
    if (!persistenceEnabled() || version !== storageVersion) return;
    const saved = await readCheckpoint<T>(key);
    if (version !== storageVersion || !persistenceEnabled()) return;
    offered = saved?.revision === revision ? undefined : saved;
    revision = saved?.revision;
    if (rebase && !saved) clean = editor.signature();
    enabled = true;
    show();
    queue();
  }

  function queue() {
    clearTimeout(timer);
    const signature = editor.signature();
    if (signature !== observed) { observed = signature; editRevision++; }
    if (!enabled || offered || busy || writing || !persistenceEnabled()) return;
    if (signature === clean) return;
    timer = setTimeout(() => {
      const version = storageVersion, capturedRevision = editRevision;
      let superseded = false;
      writing = (async () => {
        const draft = await editor.capture();
        if (version !== storageVersion || !enabled || !persistenceEnabled() || clean === signature) return;
        if (signature !== editor.signature()) {
          superseded = true;
          return;
        }
        const next = { revision: uid(), value: draft };
        if (!await replaceCheckpoint(key, revision, next)) {
          enabled = false;
          void Promise.resolve().then(() => sync()).catch(reportError);
          return;
        }
        revision = next.revision;
        if (version === storageVersion) { clean = signature; failedSave = false; }
      })().catch(reportError).finally(() => {
        writing = undefined;
        show();
        // Dirty work is independent of a successful commit. A failed A write
        // must still allow newer B, without repeatedly retrying unchanged A.
        if (version === storageVersion && (superseded ||
            (capturedRevision !== editRevision && editor.signature() !== clean) ||
            (clean === signature && editor.signature() !== signature))) queue();
      });
    }, 400);
  }

  async function submitted(signature: string) {
    if (offered || editor.signature() !== signature) return;
    clearTimeout(timer);
    const version = ++storageVersion;
    clean = signature;
    failedSave = false;
    show();
    await writing;
    if (version !== storageVersion) return;
    try {
      if (offered || editor.signature() !== signature || !revision || !persistenceEnabled()) return;
      if (await replaceCheckpoint(key, revision, undefined)) revision = undefined;
      else await sync();
    } finally { queue(); }
  }

  function reportError() {
    failedSave = editor.signature() !== clean;
    show();
    toast("The draft could not be saved. Check browser storage availability.", true);
  }

  return { sync, queue, submitted };
}
