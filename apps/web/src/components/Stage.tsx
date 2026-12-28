export interface StageProps {
  art?: string;
  art2?: string;
  active?: 'a' | 'b';
  showSecond?: boolean;
}

export function Stage({ art, art2, active = 'a', showSecond = false }: StageProps) {
  return (
    <div className="stage" aria-hidden="true">
      <div
        className={`stage__art${active === 'a' ? ' is-on' : ''}`}
        style={art ? { backgroundImage: `url("${art}")` } : undefined}
      />
      {showSecond ? (
        <div
          className={`stage__art2${active === 'b' ? ' is-on' : ''}`}
          style={art2 ? { backgroundImage: `url("${art2}")` } : undefined}
        />
      ) : null}
      <div className="stage__mesh" />
      <div className="stage__scrim" />
      {/* 海报态专属压暗层：氛围态由 CSS 保持 opacity 0，不参与视觉 */}
      <div className="stage__poster-scrim" />
      <div className="stage__grain" />
    </div>
  );
}
