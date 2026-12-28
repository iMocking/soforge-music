/* 作业表：console.js:424-437（jobsTable）。后端没有 job 表（G-3），这张表整体由 demoChip 标明。 */

import { Brk, Icon, SrcMark } from './ui';
import { bytes } from '../lib/format';
import type { Job, JobState } from '../data/fixtures';

const ST: Record<JobState, [string, string, string]> = {
  done: ['ok', 'check', '完成'],
  skip: ['warn', 'clock', '已存在'],
  fail: ['danger', 'alert', '失败'],
  run: ['accent', 'refresh', '进行中'],
};

const HEADS = ['作业', '状态', '对象键', '字节', '耗时', '说明'];

export function JobsTable({ jobs }: { jobs: Job[] }) {
  return (
    <table className="wt">
      <thead>
        <tr>
          {HEADS.map((h) => (
            <th data-static key={h}>
              <span>{h}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => {
          const s = ST[j.state];
          return (
            <tr key={j.id}>
              <td className="u-id">
                {j.id}
                <br />
                <SrcMark name={j.src} />
              </td>
              <td>
                <span className={'badge badge--' + s[0]}>
                  <Icon n={s[1]} />
                  {s[2]}
                </span>
              </td>
              <td>
                <span className="u-id">
                  <Brk s={j.src === 'audius' && j.state === 'done' ? 'audio/' + j.src + '/' + j.ext + '.flac' : '—'} />
                </span>
              </td>
              <td className="u-num">{bytes(j.bytes)}</td>
              <td className="u-num">{j.ms ? j.ms + ' ms' : '—'}</td>
              <td>
                <span className="spec-line">
                  {j.msg || '—'}
                  {!!j.http && (
                    <span className="u-id">
                      HTTP {j.http}
                      {j.code ? ' / code=' + j.code : ''}
                    </span>
                  )}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
