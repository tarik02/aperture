import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { ViewRef } from "../surface.tsx";
import { MenuSeparator } from "./item.tsx";

export interface MenuGroupsProps {
  readonly groups: readonly { readonly name: string; readonly items: ReactNode }[];
}

/** A group whose items show nothing takes no line, which only its height tells. */
export function MenuGroups({ groups }: MenuGroupsProps) {
  const views = useRef(new Map<string, ViewRef>());
  const [shown, setShown] = useState<readonly string[]>([]);
  const look = () => {
    const now = groups
      .map(({ name }) => name)
      .filter((name) => (views.current.get(name)?.getBoundingClientRect().height ?? 0) > 0);
    if (now.join("\n") !== shown.join("\n")) {
      setShown(now);
    }
  };
  useLayoutEffect(look);
  return groups.map(({ name, items }) => (
    <View key={name}>
      {shown.indexOf(name) > 0 ? <MenuSeparator /> : null}
      <View
        ref={(view) => {
          if (view !== null) {
            views.current.set(name, view);
          }
        }}
        collapsable={false}
        onLayout={look}
      >
        {items}
      </View>
    </View>
  ));
}
