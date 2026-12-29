import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { MenuSeparator } from "./item.tsx";

export interface MenuGroupsProps {
  readonly groups: readonly { readonly name: string; readonly items: ReactNode }[];
}

/**
 * Groups of items with a line between them. A group whose items show nothing takes no line,
 * which only its height tells: what is in it may be anybody's.
 */
export function MenuGroups({ groups }: MenuGroupsProps) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const first = groups.find(({ name }) => shown.has(name))?.name;
  return groups.map(({ name, items }) => (
    <View key={name}>
      {shown.has(name) && name !== first ? <MenuSeparator /> : null}
      <View
        collapsable={false}
        onLayout={({ nativeEvent }) => {
          const isShown = nativeEvent.layout.height > 0;
          setShown((before) => {
            if (before.has(name) === isShown) {
              return before;
            }
            const after = new Set(before);
            if (isShown) {
              after.add(name);
            } else {
              after.delete(name);
            }
            return after;
          });
        }}
      >
        {items}
      </View>
    </View>
  ));
}
