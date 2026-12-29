import type { Session, Snapshot } from "@aperture-browser/session-client";
import { useSessionSnapshot } from "../hooks.ts";
import { type Action, Notice } from "./parts.tsx";

/** What there is to do with what the page's menu was asked for on. */
const actionsOf = (session: Session, menu: NonNullable<Snapshot["menu"]>): readonly Action[] => {
  const { link, image, text, editable } = menu;
  const actions: Action[] = [];
  if (link !== undefined) {
    actions.push({
      name: "Open in new tab",
      act: () => session.go({ url: link }, { newTab: true }),
    });
  }
  if (image !== undefined) {
    actions.push(
      { name: "Open image", act: () => session.go({ url: image }, { newTab: true }) },
      { name: "Copy image", act: () => session.copyPicture(image) },
    );
  }
  if (text !== undefined) {
    actions.push({ name: "Copy", act: () => session.copySelection() });
  }
  if (editable) {
    actions.push({ name: "Paste", act: () => void session.paste() });
  }
  return actions;
};

/** The page's menu, by a finger that rests or the right button. */
export function PageMenu({ session }: { readonly session: Session }) {
  const { menu } = useSessionSnapshot(session);
  if (menu === undefined) {
    return null;
  }
  const actions = actionsOf(session, menu).map(({ name, act }) => ({
    name,
    act: () => {
      act();
      session.dismissMenu();
    },
  }));
  return (
    <Notice
      text={menu.link ?? menu.text ?? "This page"}
      actions={[...actions, { name: "Close", act: () => session.dismissMenu() }]}
    />
  );
}
