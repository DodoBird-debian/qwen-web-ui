import { button, node, toast, uid } from "../lib/dom";
import { persistenceEnabled, readCheckpoint, replaceCheckpoint } from "../storage/db";
import type { Checkpoint } from "../storage/indexeddb";
import { describeStorageError, formatQuotaErrorMessage, isQuotaExceededError } from "../storage/quota";

const key = "editor-draft";

export function bindDraftRecovery<T>(root: HTMLElement, editor: {
  signature: () => string;
  capture: () => Promise<T>;
  restore: (draft: T) => Promise<void>;
  openHistory?: () => void;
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
  let errorToken = 0;
  let failedSave = false;
  let failedMessage = "";
  let failedQuota = false;

  function show() {
    root.replaceChildren();
    root.hidden = !offered && !failedSave;
    if (!offered) {
      if (failedSave) {
        const retry = button('Retry saving draft', async () => {
          errorToken += 1;
          failedSave = false;
          failedMessage = "";
          failedQuota = false;
          show();
          if (enabled) queue(); else await sync().catch(reportError);
        });
        retry.disabled = !!writing || busy || !persistenceEnabled();
        root.append(node('span', '', failedMessage || 'The latest draft has not been saved.'), retry);
        if (failedQuota && editor.openHistory) {
          root.append(button('Open job history', () => editor.openHistory!(), 'text-button'));
        }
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
    errorToken += 1;
    enabled = false;
    offered = undefined;
    failedSave = false;
    failedMessage = "";
    failedQuota = false;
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
    if (signature === clean) {
      if (failedSave) {
        failedSave = false;
        failedQuota = false;
        failedMessage = "";
        errorToken += 1;
        show();
      }
      return;
    }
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
        if (version === storageVersion) {
          errorToken += 1;
          clean = signature;
          failedSave = false;
          failedMessage = "";
          failedQuota = false;
        }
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
    errorToken += 1;
    clean = signature;
    failedSave = false;
    failedMessage = "";
    failedQuota = false;
    show();
    await writing;
    if (version !== storageVersion) return;
    try {
      if (offered || editor.signature() !== signature || !revision || !persistenceEnabled()) return;
      if (await replaceCheckpoint(key, revision, undefined)) revision = undefined;
      else await sync();
    } finally { queue(); }
  }

  function reportError(error?: unknown) {
    const version = storageVersion;
    const token = ++errorToken;
    const stillDirty = editor.signature() !== clean;
    failedSave = stillDirty;
    if (stillDirty) {
      failedQuota = isQuotaExceededError(error);
      failedMessage = failedQuota
        ? formatQuotaErrorMessage("draft")
        : "The draft could not be saved. Check browser storage availability.";
    } else {
      failedQuota = false;
      failedMessage = "";
    }
    show();
    void describeStorageError(
      error,
      "draft",
      "The draft could not be saved. Check browser storage availability.",
    ).then((info) => {
      if (version !== storageVersion || token !== errorToken) return;
      if (stillDirty && !failedSave) return;
      if (stillDirty) {
        failedQuota = info.quotaExceeded;
        failedMessage = info.message;
        show();
      }
      toast(info.message, true);
    });
  }

  return { sync, queue, submitted };
}
