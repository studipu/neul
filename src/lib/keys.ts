// 화면에 보여 줄 단축키 이름. 동작은 Ctrl 과 ⌘ 를 모두 받지만, macOS 에서는
// Ctrl+클릭이 우클릭이라 ⌘ 로 안내해야 "끌어서 복사"가 맞는다.

const mac = /Mac/i.test(navigator.platform);

export const MOD = mac ? "⌘" : "Ctrl";
export const ALT = mac ? "⌥" : "Alt";
export const SHIFT = mac ? "⇧" : "Shift";
export const CTRL = mac ? "⌃" : "Ctrl";

/** 조합 키 표기: macOS 는 붙여 쓰고(⌘Z), 그 밖에는 + 로 잇는다(Ctrl+Z). */
export function combo(...keys: string[]): string {
  return keys.join(mac ? "" : "+");
}
