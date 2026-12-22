import type { ReactNode } from "react";

/** 공통 라인 아이콘 래퍼 — 일관된 크기/스트로크(2)/currentColor. */
function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const ChevronLeft = () => (
  <Icon>
    <path d="M15 18l-6-6 6-6" />
  </Icon>
);

export const ChevronRight = () => (
  <Icon>
    <path d="M9 18l6-6-6-6" />
  </Icon>
);

/** 설정 — 조절 막대. 톱니는 16px에서 해(테마) 아이콘과 구분되지 않는다. */
export const SettingsIcon = () => (
  <Icon>
    <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
    <circle cx="16" cy="7" r="2.6" />
    <circle cx="8" cy="17" r="2.6" />
  </Icon>
);

export const MoonIcon = () => (
  <Icon>
    <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" />
  </Icon>
);

export const SunIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5" />
  </Icon>
);

/** 새벽(이른 시간) 펼치기/접기 토글 아이콘. */
export const SunriseIcon = () => (
  <Icon>
    <path d="M17 18a5 5 0 0 0-10 0M12 2v6M9 5l3-3 3 3M2 18h2M20 18h2M2 22h20" />
  </Icon>
);

/** 하루 템플릿 자동완성(스마트 채우기) 아이콘. */
export const SparklesIcon = () => (
  <Icon>
    <path d="M12 3l1.7 4.6 4.6 1.7-4.6 1.7L12 15.6l-1.7-4.6L5.7 9.3l4.6-1.7L12 3z" />
    <path d="M19 4l.6 1.7L21.3 6.3l-1.7.6L19 8.6l-.6-1.7L16.7 6.3l1.7-.6L19 4z" />
  </Icon>
);

/** 위젯 — 일정 카드(헤더 + 목록 줄 + 점) 형상. */
export const WidgetIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M3 9h18M7 13h7M7 16.5h5" />
    <circle cx="16.5" cy="14.5" r="1.1" fill="currentColor" stroke="none" />
  </Icon>
);

/** 중요 표시 별. filled=true면 채워진다. */
export const StarIcon = ({
  filled = false,
  size = 16,
}: {
  filled?: boolean;
  size?: number;
}) => (
  <Icon size={size}>
    <path
      d="M12 2.6l2.7 5.6 6.1.8-4.4 4.2 1.1 6-5.5-3-5.5 3 1.1-6L3.2 9l6.1-.8L12 2.6z"
      fill={filled ? "currentColor" : "none"}
    />
  </Icon>
);

/** 날짜 메모 — 접힌 문서 + 줄. */
export const MemoIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M5 3h9l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
    <path d="M14 3v6h6M8 13h6M8 16.5h4" />
  </Icon>
);

/** 말풍선 + 반짝임 — 자연어 입력 */
export const ChatSparkIcon = () => (
  <Icon>
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
    <path d="M12 8.5v4M10 10.5h4" />
  </Icon>
);

export const TrashIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
  </Icon>
);
