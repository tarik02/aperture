export { ApertureSession, type ApertureSessionProps } from "./aperture-session.tsx";
export { ApertureUIRoot, type ApertureUIRootProps } from "./ui-root.tsx";
export type { NativeClipboard } from "./clipboard.ts";
export type { NativeShortcuts } from "./edit-keys.ts";
export { giveFiles, type NativeFiles, type PickedFile, type SessionFile } from "./files.ts";
export {
  type KeptSessionOptions,
  type KeptSessionState,
  useKeptSession,
  useSnapshotOf,
  useVideoUrl,
} from "./hooks.ts";
export type { NativePlayer, PlayerViewProps, VideoPlayer, VideoSource } from "./player.ts";
export {
  type NativeParts,
  type NativePlatform,
  nativePlatform,
  type VideoViewProps,
} from "./platform.ts";
export {
  SessionProvider,
  type SessionProviderProps,
  type ShownConnection,
  usePlatform,
  useShownConnection,
} from "./session.tsx";
export { SessionKeys, type SessionKeysHandle, type SessionKeysProps } from "./session-keys.tsx";
export {
  SessionPicture,
  type SessionPictureHandle,
  type SessionPictureProps,
} from "./session-picture.tsx";

export {
  SessionWorkbench,
  type SessionWorkbenchProps,
  WorkbenchFrame,
  type WorkbenchFrameProps,
} from "./components/session-workbench.tsx";
export { type Workbench, WorkbenchProvider, useWorkbench } from "./workbench/context.tsx";
export { useLayout, type WorkbenchLayout } from "./workbench/layout.ts";
export { WorkbenchMenuSlot } from "./workbench/menu-slot.tsx";
export { workbenchContributions } from "./workbench/own.ts";
export { type ClipboardActs, useClipboardActs } from "./workbench/clipboard.ts";
export { type Files, useFiles } from "./workbench/files.ts";
export { AddressBar } from "./components/address-bar.tsx";
export { BrowserViewport, type BrowserViewportProps } from "./components/browser-viewport.tsx";
export { SessionFilesButton } from "./components/files/files-button.tsx";
export { FilesSheet, type FilesSheetProps } from "./components/files/files-sheet.tsx";
export { FilesView, type FilesViewProps } from "./components/files/files-view.tsx";
export { KeptGallery } from "./components/kept/kept-gallery.tsx";
export { KeptItems } from "./components/kept/kept-items.tsx";
export { LeaseOverlay } from "./components/lease-overlay.tsx";
export { MemberAvatar, type MemberAvatarProps, MemberDot } from "./components/members.tsx";
export * from "./components/page-menu.tsx";
export { PageModeItem } from "./components/page-mode.tsx";
export { PictureMark } from "./components/picture-mark.tsx";
export { PeopleSheet, type PeopleSheetProps } from "./components/phone/people-sheet.tsx";
export { PhoneBar, type PhoneBarProps } from "./components/phone/phone-bar.tsx";
export * from "./components/phone/phone-menu.tsx";
export { PhoneWorkbench } from "./components/phone/phone-workbench.tsx";
export { TabSwitcher, type TabSwitcherProps } from "./components/phone/tab-switcher.tsx";
export { PictureItems, PointersItem, ViewportItems } from "./components/picture-menu.tsx";
export * from "./components/recording-menu.tsx";
export { SessionPresence, type SessionPresenceProps } from "./components/session-presence.tsx";
export {
  BrowserTabStrip,
  type BrowserTabStripProps,
} from "./components/tabs/browser-tab-strip.tsx";
export { TabAutoCloseItem } from "./components/tabs/tab-auto-close.tsx";
export { TabFavicon } from "./components/tabs/tab-favicon.tsx";
export * from "./components/tabs/tab-menu.tsx";
export { WorkbenchTitlebar } from "./components/titlebar.tsx";
export * from "./components/toolbar.tsx";
export * from "./components/toolbar-actions.tsx";

export {
  Button,
  type ButtonProps,
  type ButtonVariant,
  IconButton,
  type IconButtonProps,
} from "./ui/button.tsx";
export { Checkbox, type CheckboxProps } from "./ui/checkbox.tsx";
export { Field, type FieldProps } from "./ui/field.tsx";
export { HoverCard, type HoverCardProps } from "./ui/hover-card.tsx";
export { Icon, type IconName, type IconProps } from "./ui/icon.tsx";
export { ContextMenu, type ContextMenuProps } from "./ui/menu/context-menu.tsx";
export { MenuGroups, type MenuGroupsProps } from "./ui/menu/groups.tsx";
export {
  MenuCheckboxItem,
  type MenuCheckboxItemProps,
  type MenuChoice,
  MenuItem,
  type MenuItemProps,
  MenuLabel,
  MenuRadioGroup,
  type MenuRadioGroupProps,
  MenuSeparator,
} from "./ui/menu/item.tsx";
export { MenuButton, type MenuButtonProps } from "./ui/menu/menu-button.tsx";
export { MenuSub, type MenuSubProps } from "./ui/menu/menu-sub.tsx";
export { Menu, type MenuProps, type MenuState, useMenu } from "./ui/menu/menu.tsx";
export { Popover, type PopoverProps } from "./ui/popover.tsx";
export { Portal } from "./ui/portal.tsx";
export { Sheet, type SheetProps } from "./ui/sheet.tsx";
export { Spinner } from "./ui/spinner.tsx";
export { type Anchor, type Surface, useSurface, type ViewRef } from "./ui/surface.tsx";
export { Text, type TextProps } from "./ui/text.tsx";
export type { ToastNotice, ToastStore } from "./ui/toasts.ts";
export { Tooltip, type TooltipProps } from "./ui/tooltip.tsx";
export { type Color, fade } from "./theme/color.ts";
export {
  type Fonts,
  type Radii,
  type Theme,
  ThemeProvider,
  type ThemeProviderProps,
  type ThemeTokens,
  type Tokens,
  useTheme,
} from "./theme/theme.tsx";

export {
  type Act,
  type AddressControl,
  type Appearance,
  type ApertureSessionFeatures,
  type ApertureTheme,
  type ChoiceStorage,
  type InputState,
  type Lease,
  type LeaseState,
  type Notice,
  type NoticeAction,
  type Notices,
  type RecordingsControl,
  type ResolvedSessionFeatures,
  resolveContributions,
  type SessionFeatures,
  type SlotProps,
  tabLabel,
  type TabSound,
  useAddress,
  useInputState,
  useLease,
  useNotices,
  useReconnect,
  useSession,
  useSessionSnapshot,
  useTabSound,
  useWatchedTarget,
  type WorkbenchContribution,
  type WorkbenchContributions,
  type WorkbenchProviderProps,
  WorkbenchSlot,
  type WorkbenchSlotName,
  type WorkbenchSlotProps,
} from "@aperture-browser/workbench-core";
export { addressOf, connect, keepConnected } from "@aperture-browser/session-client";
export type * from "@aperture-browser/session-client";
