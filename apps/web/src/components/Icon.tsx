import type { SVGProps } from 'react';

/* 共享 SVG 图标精灵（24×24，stroke 1.7–1.9，单一视觉语言）
   在 App 根部渲染一次隐藏 <svg>，页面内 <use href="#i-..."> 引用。 */
export function IconSprite() {
  return (
    <svg width={0} height={0} style={{ position: 'absolute' }} aria-hidden="true" focusable="false">
      <symbol id="i-play" viewBox="0 0 24 24">
        <path
          d="M8 5.4v13.2a1 1 0 0 0 1.53.85l10.2-6.6a1 1 0 0 0 0-1.7L9.53 4.55A1 1 0 0 0 8 5.4Z"
          fill="currentColor"
        />
      </symbol>
      <symbol id="i-pause" viewBox="0 0 24 24">
        <path d="M7.5 4.5h3v15h-3zM13.5 4.5h3v15h-3z" fill="currentColor" />
      </symbol>
      <symbol id="i-prev" viewBox="0 0 24 24">
        <path
          d="M18.5 5.6v12.8a.8.8 0 0 1-1.22.68l-9-6.4a.8.8 0 0 1 0-1.36l9-6.4a.8.8 0 0 1 1.22.68Z"
          fill="currentColor"
        />
        <rect x="4.5" y="5" width="2.2" height="14" rx="1.1" fill="currentColor" />
      </symbol>
      <symbol id="i-next" viewBox="0 0 24 24">
        <path
          d="M5.5 5.6v12.8a.8.8 0 0 0 1.22.68l9-6.4a.8.8 0 0 0 0-1.36l-9-6.4A.8.8 0 0 0 5.5 5.6Z"
          fill="currentColor"
        />
        <rect x="17.3" y="5" width="2.2" height="14" rx="1.1" fill="currentColor" />
      </symbol>
      <symbol id="i-shuffle" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 4h4v4" />
          <path d="M20 4l-6.6 6.6" />
          <path d="M4 20l6.6-6.6" />
          <path d="M4 4l4.4 4.4" />
          <path d="M16 20h4v-4" />
          <path d="M20 20l-4.4-4.4" />
        </g>
      </symbol>
      <symbol id="i-repeat" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17 3l3 3-3 3" />
          <path d="M20 6H8a4 4 0 0 0-4 4v1" />
          <path d="M7 21l-3-3 3-3" />
          <path d="M4 18h12a4 4 0 0 0 4-4v-1" />
        </g>
      </symbol>
      <symbol id="i-repeat-one" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17 3l3 3-3 3" />
          <path d="M20 6H8a4 4 0 0 0-4 4v1" />
          <path d="M7 21l-3-3 3-3" />
          <path d="M4 18h12a4 4 0 0 0 4-4v-1" />
          <path d="M12.6 14.5v-4l-1.4 1" />
        </g>
      </symbol>
      <symbol id="i-heart" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          d="M12 20s-7.2-4.5-9.1-8.6C1.5 8 3.4 4.6 6.9 4.6c2 0 3.5 1.1 4.4 2.5.3.5.9.5 1.2 0 .9-1.4 2.4-2.5 4.4-2.5 3.5 0 5.4 3.4 4 6.8C18.2 15.5 12 20 12 20Z"
        />
      </symbol>
      <symbol id="i-heart-fill" viewBox="0 0 24 24">
        <path
          fill="currentColor"
          d="M12 20.4s-7.6-4.7-9.6-9.1C.9 7.2 3 3.6 6.7 3.6c2.1 0 3.8 1.2 4.7 2.7.3.5 1 .5 1.3 0 .9-1.5 2.6-2.7 4.7-2.7 3.7 0 5.8 3.6 4.3 7.7-2 4.4-9.7 9.1-9.7 9.1Z"
        />
      </symbol>
      <symbol id="i-download" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v11" />
          <path d="M7.5 10.5L12 15l4.5-4.5" />
          <path d="M4 18.5v1A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-1" />
        </g>
      </symbol>
      <symbol id="i-queue" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 6.5h11M4 12h11M4 17.5h7" />
          <path d="M18.5 9.5v8.2" />
          <circle cx="16.6" cy="18.2" r="1.9" fill="currentColor" stroke="none" />
        </g>
      </symbol>
      <symbol id="i-list" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 6.5h16M4 12h16M4 17.5h11" />
        </g>
      </symbol>
      <symbol id="i-plus" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
          <path d="M12 5.5v13M5.5 12h13" />
        </g>
      </symbol>
      <symbol id="i-edit" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.4 19.6l.9-3.4 9.7-9.7a1.9 1.9 0 0 1 2.7 0l.8.8a1.9 1.9 0 0 1 0 2.7l-9.7 9.7-3.4.9Z" />
          <path d="M14.2 7.4l3.2 3.2" />
        </g>
      </symbol>
      <symbol id="i-volume" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 9.5h3L11.5 6v12L7 14.5H4z" fill="currentColor" stroke="none" />
          <path d="M15 9.4a3.6 3.6 0 0 1 0 5.2" />
          <path d="M17.8 6.8a7.4 7.4 0 0 1 0 10.4" />
        </g>
      </symbol>
      <symbol id="i-mute" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 9.5h3L11.5 6v12L7 14.5H4z" fill="currentColor" stroke="none" />
          <path d="M15.5 9.5l5 5M20.5 9.5l-5 5" />
        </g>
      </symbol>
      <symbol id="i-palette" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          d="M12 21a9 9 0 1 1 0-18c4.9 0 9 3.4 9 7.5 0 2.5-2 4-4.2 4H15a2 2 0 0 0-1.4 3.4c.5.5.4 1.4-.3 1.9-.6.4-1.3.7-1.3.7Z"
        />
        <circle cx="7.6" cy="10.4" r="1.2" fill="currentColor" />
        <circle cx="11" cy="7.2" r="1.2" fill="currentColor" />
        <circle cx="15.4" cy="8.6" r="1.2" fill="currentColor" />
      </symbol>
      <symbol id="i-search" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="11" cy="11" r="6.4" />
          <path d="M15.8 15.8L20.5 20.5" />
        </g>
      </symbol>
      <symbol id="i-more" viewBox="0 0 24 24">
        <g fill="currentColor">
          <circle cx="5.5" cy="12" r="1.7" />
          <circle cx="12" cy="12" r="1.7" />
          <circle cx="18.5" cy="12" r="1.7" />
        </g>
      </symbol>
      <symbol id="i-close" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </g>
      </symbol>
      <symbol id="i-chevron-down" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M6 9.5l6 6 6-6"
        />
      </symbol>
      <symbol id="i-chevron-left" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M14.5 5.5L8 12l6.5 6.5"
        />
      </symbol>
      <symbol id="i-lyrics" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 6.5h16M4 11h11M4 15.5h14M4 20h8" />
        </g>
      </symbol>
      <symbol id="i-image" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
          <rect x="3.2" y="4.8" width="17.6" height="14.4" rx="3" />
          <circle cx="8.6" cy="10" r="1.7" />
          <path d="M4.5 17l4.4-4.2a2 2 0 0 1 2.7 0l4.2 4.1" />
          <path d="M14.6 14.2l1.6-1.5a2 2 0 0 1 2.7 0l1.1 1" />
        </g>
      </symbol>
      <symbol id="i-check" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M5 12.5l4.5 4.5L19 7"
        />
      </symbol>
      <symbol id="i-trash" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M4.5 7h15" />
          <path d="M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7" />
          <path d="M6.5 7l.9 12.1A1.6 1.6 0 0 0 9 20.6h6a1.6 1.6 0 0 0 1.6-1.5L17.5 7" />
        </g>
      </symbol>
      <symbol id="i-disc" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.7">
          <circle cx="12" cy="12" r="8.6" />
          <circle cx="12" cy="12" r="2.6" />
        </g>
      </symbol>
      <symbol id="i-library" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
          <rect x="3.4" y="3.4" width="7.2" height="7.2" rx="1.8" />
          <rect x="13.4" y="3.4" width="7.2" height="7.2" rx="1.8" />
          <rect x="3.4" y="13.4" width="7.2" height="7.2" rx="1.8" />
          <rect x="13.4" y="13.4" width="7.2" height="7.2" rx="1.8" />
        </g>
      </symbol>
      <symbol id="i-sparkle" viewBox="0 0 24 24">
        <path
          fill="currentColor"
          d="M12 2.6l1.7 5 5 1.7-5 1.7-1.7 5-1.7-5-5-1.7 5-1.7zM19.4 15.2l.8 2.3 2.3.8-2.3.8-.8 2.3-.8-2.3-2.3-.8 2.3-.8z"
        />
      </symbol>
      <symbol id="i-waveform" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M3 12v0M6 8.5v7M9 5.5v13M12 9.5v5M15 4.5v15M18 8v8M21 11v2" />
        </g>
      </symbol>
      <symbol id="i-wave-line" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2.5 12c1.6-6 3.2-6 4.8 0s3.2 6 4.8 0 3.2-6 4.8 0 3.2 6 4.6 0" />
        </g>
      </symbol>
      <symbol id="i-share" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="17.5" cy="6" r="2.6" />
          <circle cx="6.5" cy="12" r="2.6" />
          <circle cx="17.5" cy="18" r="2.6" />
          <path d="M8.8 10.7l6.4-3.4M8.8 13.3l6.4 3.4" />
        </g>
      </symbol>
      <symbol id="i-clock" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <circle cx="12" cy="12" r="8.4" />
          <path d="M12 7.6V12l3.2 2" />
        </g>
      </symbol>
      <symbol id="i-shield" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
          <path d="M12 3l7.5 3v6c0 4.4-3.1 7.9-7.5 9-4.4-1.1-7.5-4.6-7.5-9V6z" />
          <path d="M8.8 12.2l2.2 2.2 4.2-4.4" strokeLinecap="round" />
        </g>
      </symbol>
      <symbol id="i-user" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="8.4" r="3.9" />
          <path d="M4.9 20.2c.7-3.8 3.6-5.8 7.1-5.8s6.4 2 7.1 5.8" />
        </g>
      </symbol>
      <symbol id="i-mail" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.2" y="5.6" width="17.6" height="12.8" rx="2.9" />
          <path d="M4.6 8.4l6.3 4.7a1.9 1.9 0 0 0 2.2 0l6.3-4.7" />
        </g>
      </symbol>
      <symbol id="i-alert" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.7 4.3L2.9 17.7A1.6 1.6 0 0 0 4.3 20.1h15.4a1.6 1.6 0 0 0 1.4-2.4L13.3 4.3a1.55 1.55 0 0 0-2.6 0Z" />
          <path d="M12 9.7v4.1" />
          <path d="M12 17.1h.01" />
        </g>
      </symbol>
      <symbol id="i-info" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="12" r="8.4" />
          <path d="M12 11.3v4.9" />
          <path d="M12 7.9h.01" />
        </g>
      </symbol>
      <symbol id="i-logout" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9.6 20.4H6.1A1.9 1.9 0 0 1 4.2 18.5V5.5a1.9 1.9 0 0 1 1.9-1.9h3.5" />
          <path d="M15.7 8.4l4.3 3.6-4.3 3.6" />
          <path d="M20 12h-9.4" />
        </g>
      </symbol>
      <symbol id="i-monitor" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.2" y="4.6" width="17.6" height="11.6" rx="2.5" />
          <path d="M9 19.9h6" />
          <path d="M12 16.2v3.7" />
        </g>
      </symbol>
      <symbol id="i-crown" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M3.5 7.4l3.7 3.1 3.2-5.3a1.95 1.95 0 0 1 3.2 0l3.2 5.3 3.7-3.1-1.9 10.3a1.6 1.6 0 0 1-1.6 1.3H7a1.6 1.6 0 0 1-1.6-1.3L3.5 7.4Z"
        />
      </symbol>
      <symbol id="i-flag" viewBox="0 0 24 24">
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.6 20.6V4.4" />
          <path d="M5.6 5.4l11.2-1.8a1.5 1.5 0 0 1 1.7 1.9l-1.7 5.9a1.5 1.5 0 0 1-1.7 1L5.6 9.8" />
        </g>
      </symbol>
      <symbol id="i-chevron-right" viewBox="0 0 24 24">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9.6 5.5L16.1 12l-6.5 6.5"
        />
      </symbol>
    </svg>
  );
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: string;
}

export function Icon({ name, ...rest }: IconProps) {
  return (
    <svg {...rest}>
      <use href={`#i-${name}`} />
    </svg>
  );
}
