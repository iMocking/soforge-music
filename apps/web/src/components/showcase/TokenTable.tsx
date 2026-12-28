import type { ContrastRow } from '../../lib/contrast';

export function TokenTable({ rows }: { rows: ContrastRow[] }) {
  return (
    <table className="tt" id="tokenTable">
      <thead>
        <tr>
          <th>Token</th>
          <th>值</th>
          <th>用途</th>
          <th>对比度</th>
          <th>判定</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          if (row.kind === 'text') {
            return (
              <tr key={row.token}>
                <td className="mono">{row.token}</td>
                <td>
                  <span className="sw" style={{ background: row.value }} />{' '}
                  <span className="mono">{row.value}</span>
                </td>
                <td>{row.use}</td>
                <td className="mono">{row.ratio.toFixed(2)}:1</td>
                <td className={row.ok ? 'pass' : 'fail'}>
                  {row.ok ? `PASS ≥ ${row.threshold}` : 'LOW'}
                </td>
              </tr>
            );
          }
          if (row.kind === 'bg') {
            return (
              <tr key="--bg">
                <td className="mono">--bg</td>
                <td>
                  <span className="sw" style={{ background: row.value }} />
                </td>
                <td>页面底色</td>
                <td className="mono">—</td>
                <td className="mono">基准</td>
              </tr>
            );
          }
          return (
            <tr key="--accent">
              <td className="mono">--accent</td>
              <td>
                <span className="sw" style={{ background: row.value }} />
              </td>
              <td>填充控件 / 已播波形</td>
              <td className="mono">{row.ratio.toFixed(2)}:1</td>
              <td className={row.ok ? 'pass' : 'fail'}>图形 ≥ 3</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
