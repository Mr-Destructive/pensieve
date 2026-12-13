import type { Note } from "../lib/model";
import { slugProblemText, validateSlug } from "../lib/links";
import { navigate, notePath } from "../lib/router";
import { store } from "../lib/store";
import { setNoteLink } from "./actions";
import { promptText, toast } from "./dialogs";

/** Lowercase, spaces to dashes, as you type -- but keep a trailing dash so "my-" can become "my-book". */
const typing = (v: string) =>
  v
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-/, "");

export async function editNoteLink(id: string) {
  const note = store.get<Note>(id);
  if (!note) return;
  const value = await promptText("Edit link", note.slug ?? "", {
    prefix: `${window.location.host}/n/`,
    placeholder: "my-note",
    confirm: "Save link",
    hint: note.slugCustom
      ? "Old links keep working after you change it."
      : "Follows the title until you change it. Old links keep working.",
    transform: typing,
    validate: (v) => {
      const problem = validateSlug(v.replace(/-+$/, ""), id);
      return problem ? slugProblemText[problem] : null;
    },
    alt: note.slugCustom ? { label: "Follow title", value: "" } : undefined,
  });
  if (value === null) return;
  setNoteLink(id, value.replace(/-+$/, ""));
  const path = notePath(id);
  if (window.location.pathname !== path && window.location.pathname.startsWith("/n/")) navigate(path, { replace: true });
  toast(value ? `Link is now /n/${store.get<Note>(id)?.slug}` : "Link follows the title again");
}

export async function copyNoteLink(id: string) {
  const url = `${window.location.origin}${notePath(id)}`;
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied");
  } catch {
    toast(url);
  }
}
