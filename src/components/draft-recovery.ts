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

  function show() {
    root.replaceChildren();
    root.hidden = !offered;
    if (!offered) return;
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
    if (!enabled || offered || busy || writing || !persistenceEnabled()) return;
    const signature = editor.signature();
    if (signature === clean) return;
    timer = setTimeout(() => {
      const version = storageVersion;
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
        clean = signature;
      })().catch(reportError).finally(() => {
        writing = undefined;
        if (superseded || (clean === signature && editor.signature() !== signature)) queue();
      });
    }, 400);
  }

  async function submitted(signature: string) {
    if (offered || editor.signature() !== signature) return;
    clearTimeout(timer);
    clean = signature;
    await writing;
    if (offered || editor.signature() !== signature || !revision || !persistenceEnabled()) return;
    if (await replaceCheckpoint(key, revision, undefined)) revision = undefined;
  }

  function reportError() {
    toast("The draft could not be saved. Check browser storage availability.", true);
  }

  return { sync, queue, submitted };
}
