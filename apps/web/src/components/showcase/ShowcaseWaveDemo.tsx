import { useMemo, useState, type CSSProperties } from 'react';
import { bandOfIndex, buildWaveLinePath, waveBandVar, waveLineYAt } from '../../lib/wave';

function frac(x: number): number {
  return x - Math.floor(x);
}

/* 演示波形：竖条与波浪线共用同一条包络 */
const AMP: number[] = Array.from({ length: 96 }, (_, i) =>
  0.22 + 0.78 * Math.abs(Math.sin(i / 9.5) * Math.cos(i / 3.1) * 0.6 + Math.sin(i / 2.3) * 0.4),
);

interface DemoBar {
  height: string;
  wd: number;
  wdl: number;
  /** 律动绑定，与播放器 .wave__bar 同一套通道：规范板演示的就是这套机制，不该退回总电平 */
  lv: string;
  amp: string;
  played: boolean;
}

const DEMO_BARS: DemoBar[] = AMP.map((a, b) => ({
  height: `${(a * 100).toFixed(0)}%`,
  wd: Math.round(1050 + frac(Math.sin(b * 12.9898) * 43758.5453) * 1500),
  wdl: -Math.round(frac(Math.sin(b * 4.1357) * 24634.6345) * 2600),
  lv: `var(${waveBandVar(bandOfIndex(b, AMP.length))})`,
  amp: (0.55 + frac(Math.sin(b * 78.233) * 43758.5453) * 0.45).toFixed(3),
  played: b < 44,
}));

/* 演示游标停在 45.8%；96 个采样点对应 lineCountForWidth(864) */
const DEMO_HEAD_X = 458;
const DEMO_HEAD_RATIO = DEMO_HEAD_X / 1000;
/* 直接复用播放器同一套单线生成逻辑，规范板与实机形态一致 */
const DEMO_PATH = buildWaveLinePath(AMP, 864);
const DEMO_HEAD_Y = Number(waveLineYAt(AMP, DEMO_HEAD_RATIO, 864).toFixed(1));

export function ShowcaseWaveDemo() {
  const [shape, setShape] = useState<'bars' | 'line'>('bars');
  const bars = useMemo(() => DEMO_BARS, []);

  return (
    <>
      <div
        className="seg"
        role="group"
        aria-label="演示音浪形态"
        style={{ marginBottom: 12 }}
      >
        <button id="dwBars" type="button" aria-pressed={shape === 'bars'} onClick={() => setShape('bars')}>
          竖条
        </button>
        <button id="dwLine" type="button" aria-pressed={shape === 'line'} onClick={() => setShape('line')}>
          波浪线
        </button>
      </div>
      <div
        className="wave demo-wave"
        id="demoWaveBox"
        data-shape={shape}
        style={{ cursor: 'default' }}
      >
        <div className="wave__bars" id="demoWave">
          {bars.map((b, i) => (
            <span
              key={i}
              className={`wave__bar${b.played ? ' is-played' : ''}`}
              style={
                {
                  height: b.height,
                  '--wd': `${b.wd}ms`,
                  '--wdl': `${b.wdl}ms`,
                  '--lv': b.lv,
                  '--lv-amp': b.amp,
                } as CSSProperties
              }
            />
          ))}
        </div>
        <svg
          className="wave__line"
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <clipPath id="demoClip">
              <rect x="0" y="0" width={DEMO_HEAD_X} height="100" />
            </clipPath>
          </defs>
          <g className="wave__breath">
            <path id="demoPathIdle" className="wave__path wave__path--idle" d={DEMO_PATH} />
            <g clipPath="url(#demoClip)">
              <path id="demoPathPlay" className="wave__path wave__path--play" d={DEMO_PATH} />
            </g>
          </g>
          <line className="wave__headbar" x1={DEMO_HEAD_X} y1="8" x2={DEMO_HEAD_X} y2="92" />
          <circle className="wave__head" cx={DEMO_HEAD_X} cy={DEMO_HEAD_Y} r="3.6" />
        </svg>
        <div className="wave__times">
          <span className="cur">1:53</span>
          <span>-2:18</span>
        </div>
      </div>
    </>
  );
}
