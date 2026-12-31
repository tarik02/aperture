import { useEffect, useEffectEvent } from "react";
import { BackHandler } from "react-native";

export function useBackButton(onBack: () => void, isOn = true): void {
  const back = useEffectEvent(onBack);
  useEffect(() => {
    if (!isOn) {
      return undefined;
    }
    const listening = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => listening.remove();
  }, [isOn]);
}
