import {
  type ApertureSessionFeatures,
  resolveContributions,
  type WorkbenchContributions,
  type WorkbenchProviderProps,
} from "@aperture-browser/workbench-core";
import { type ReactNode, Suspense, use, useMemo, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useCovered } from "../covered.ts";
import { TOUCHED } from "../platform.ts";
import { usePlatform } from "../session.tsx";
import { mix } from "../theme/color.ts";
import { useTheme } from "../theme/theme.tsx";
import { useEdges } from "../ui-root.tsx";
import { SheetsContext } from "../ui/menu/menu.tsx";
import { useThumbSide } from "../ui/side.ts";
import { SurfaceView } from "../ui/surface.tsx";
import { Toaster } from "../ui/toaster.tsx";
import { useWorkbench, WorkbenchProvider } from "../workbench/context.tsx";
import { LayoutContext, useLayout } from "../workbench/layout.ts";
import { workbenchContributions } from "../workbench/own.ts";
import {
  useDownloadNotices,
  useFileNotices,
  usePictureNotices,
} from "../workbench/session-notices.ts";
import { useBrowserShortcuts, useKeyboardOfTab } from "../workbench/shortcuts.ts";
import { BrowserViewport } from "./browser-viewport.tsx";
import { PageMenu } from "./page-menu.tsx";
import { BAR_ROOM } from "./phone/phone-bar.tsx";
import { PhoneWorkbench } from "./phone/phone-workbench.tsx";
import { WorkbenchTitlebar } from "./titlebar.tsx";
import { WorkbenchToolbar } from "./toolbar.tsx";

export interface SessionWorkbenchProps extends Omit<
  WorkbenchProviderProps,
  "contributions" | "children" | "features"
> {
  readonly features?: ApertureSessionFeatures | undefined;
  /**
   * More for the workbench's slots, each in place of the workbench's own of the same id;
   * or a function of the workbench's own that gives all there are to be.
   */
  readonly contributions?: WorkbenchContributions | undefined;
  readonly style?: StyleProp<ViewStyle>;
  /**
   * Another arrangement of the workbench's parts, in place of the usual one: the title
   * bar, the toolbar, the picture and the page's menu.
   */
  readonly children?: ReactNode;
}

/**
 * One session as a browser to work in, below a `SessionProvider`: the tab strip with the
 * session's members, the toolbar with its menus, the picture, and the menu of a right click
 * in it. On a phone it is the picture with a bar at its foot. It takes the room it is given
 * and is laid out by that, not by the screen.
 */
export function SessionWorkbench({
  contributions,
  features,
  style,
  children,
  ...provider
}: SessionWorkbenchProps) {
  const resolved = useMemo(
    () => resolveContributions(workbenchContributions, contributions),
    [contributions],
  );
  return (
    <Suspense fallback={null}>
      <Remembered>
        <WorkbenchProvider {...provider} contributions={resolved} features={features}>
          <WorkbenchFrame style={style} toaster={features?.toaster}>
            {children ?? <WorkbenchParts />}
          </WorkbenchFrame>
        </WorkbenchProvider>
      </Remembered>
    </Suspense>
  );
}

function Remembered({ children }: { readonly children: ReactNode }) {
  const { remembered } = usePlatform();
  if (remembered !== undefined) {
    use(remembered);
  }
  return children;
}

const NARROW = 600;

export interface WorkbenchFrameProps {
  readonly style?: StyleProp<ViewStyle>;
  readonly toaster?: boolean | undefined;
  readonly children?: ReactNode;
}

export function WorkbenchFrame({ style, toaster = true, children }: WorkbenchFrameProps) {
  const { colors } = useTheme();
  const { phone } = usePlatform();
  const edges = useEdges();
  const { focusSession } = useWorkbench();
  const { view, covered, measure } = useCovered();
  const [width, setWidth] = useState<number | undefined>(undefined);
  const onShortcut = useBrowserShortcuts();
  useKeyboardOfTab();
  usePictureNotices();
  useDownloadNotices();
  useFileNotices();

  // A phone on its side is wide, and has no height to spare for two rows.
  const isPhone = phone || (TOUCHED && width !== undefined && width < NARROW);
  const layout = useMemo(() => ({ isPhone, covered }), [isPhone, covered]);
  return (
    <SheetsContext value={isPhone}>
      <LayoutContext value={layout}>
        <SurfaceView
          ref={view}
          color={colors.background}
          covered={covered}
          edges={edges}
          giveKeyboardBack={focusSession}
          style={style}
          onKeyDownCapture={TOUCHED ? undefined : onShortcut}
          onLayout={({ nativeEvent }) => {
            setWidth(nativeEvent.layout.width);
            measure();
          }}
        >
          {/* Not laid out one way first and then the other: the page would be as well. */}
          {width === undefined ? null : children}
          {toaster ? <WorkbenchToaster /> : null}
        </SurfaceView>
      </LayoutContext>
    </SheetsContext>
  );
}

function WorkbenchToaster() {
  const { toasts } = useWorkbench();
  const { isPhone } = useLayout();
  const isFoot = useThumbSide() === "bottom";
  return <Toaster above={isPhone && isFoot ? BAR_ROOM : 0} toasts={toasts} />;
}

function WorkbenchParts() {
  const { features } = useWorkbench();
  const { colors } = useTheme();
  const { isPhone, covered } = useLayout();
  const edges = useEdges();
  if (isPhone) {
    return <PhoneWorkbench />;
  }
  return (
    <View
      style={[
        styles.window,
        {
          backgroundColor: mix(colors.background, colors.muted, 0.35),
          paddingBottom: Math.max(covered, edges.bottom),
          paddingLeft: edges.left,
          paddingRight: edges.right,
          paddingTop: edges.top,
        },
      ]}
    >
      <WorkbenchTitlebar />
      <WorkbenchToolbar />
      <BrowserViewport style={{ backgroundColor: colors.background }} />
      {features.pageMenu ? <PageMenu /> : null}
    </View>
  );
}

const styles = StyleSheet.create({ window: { flex: 1 } });
