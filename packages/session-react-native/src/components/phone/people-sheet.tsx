import {
  automationName,
  followedBy,
  holdsTab,
  memberFacts,
  membersInOrder,
  useSession,
  useSessionSnapshot,
} from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../../theme/theme.tsx";
import { Button } from "../../ui/button.tsx";
import { Sheet, SheetScroll } from "../../ui/sheet.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { MemberAvatar } from "../members.tsx";

export interface PeopleSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function PeopleSheet({ open, onOpenChange }: PeopleSheetProps) {
  return (
    <Sheet
      head={
        <View style={styles.head}>
          <Text size="base" weight="500">
            In the session
          </Text>
        </View>
      }
      isOpen={open}
      label="In the session"
      onClose={() => onOpenChange(false)}
    >
      <People />
    </Sheet>
  );
}

function People() {
  const session = useSession();
  const { colors } = useTheme();
  const { edges } = useSurface();
  const { presence } = useSessionSnapshot();
  const follows = useWorkbench().features.tabs;
  if (presence === undefined) {
    return null;
  }
  return (
    <SheetScroll
      contentContainerStyle={[styles.people, { paddingBottom: edges.bottom + 8 }]}
      style={styles.scrolled}
    >
      {membersInOrder(presence).map((member) => {
        const isYou = member.id === presence.you;
        const isFollowed = followedBy(presence) === member.id;
        return (
          <View key={member.id} style={styles.one}>
            <MemberAvatar
              holds={holdsTab(presence, member)}
              member={member}
              ring={colors.popover}
            />
            <View style={styles.words}>
              <Text lines={1} weight="500">
                {member.agent ? automationName(member) : member.name}
                {isYou ? " (you)" : ""}
              </Text>
              <Text lines={1} size="xs" tone="mutedForeground">
                {memberFacts(member, presence).join(" · ")}
              </Text>
            </View>
            {isYou || !follows ? null : (
              <Button
                state={{ selected: isFollowed }}
                title={isFollowed ? "Following" : "Follow"}
                variant={isFollowed ? "secondary" : "outline"}
                onPress={() => session.follow(isFollowed ? undefined : member.id)}
              />
            )}
          </View>
        );
      })}
    </SheetScroll>
  );
}

const styles = StyleSheet.create({
  head: { paddingBottom: 8, paddingHorizontal: 16 },
  scrolled: { flexGrow: 0, flexShrink: 1 },
  people: { paddingHorizontal: 16 },
  one: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 56 },
  words: { flex: 1 },
});
