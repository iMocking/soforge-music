/* 高亮：把 console.js 里「先 esc 再拼 span」的两处（highlight / 日志内嵌 <em>）改成 React 节点。
   产出的 class 与 .cjson .k/.s/.n/.b、.clog__m em 一一对应，不经 innerHTML。 */

import type { ReactNode } from 'react';

/* 键：成对引号紧跟冒号；值：冒号后的字符串 / 数字 / true|false|null。
   一次交替匹配按左右顺序扫描，与上游四条 replace 的净效果一致。 */
const JSON_TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)|:\s*("(?:[^"\\]|\\.)*"|-?\d+\.?\d*|true|false|null)/g;

export function jsonHighlight(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  JSON_TOKEN.lastIndex = 0;
  while ((m = JSON_TOKEN.exec(src)) !== null) {
    if (m.index > last) out.push(src.slice(last, m.index));
    if (m[1] !== undefined) {
      out.push(
        <span className="k" key={'h' + key++}>
          {m[1]}
        </span>,
      );
      out.push(m[2]);
    } else {
      const val = m[3] as string;
      const cls = val[0] === '"' ? 's' : val === 'true' || val === 'false' || val === 'null' ? 'b' : 'n';
      out.push(': ');
      out.push(
        <span className={cls} key={'h' + key++}>
          {val}
        </span>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

/* 提示文案与日志正文里的行内标记是夹具/响应说明自带的（<em> 键名、<b> 结论、<code> 字段名），
   逐段解析成节点，等价于原稿的 innerHTML，但不开放任意标签。 */
const INLINE_TOKEN = /<(b|code|em)>([\s\S]*?)<\/\1>/g;

export function inlineMarkup(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  INLINE_TOKEN.lastIndex = 0;
  while ((m = INLINE_TOKEN.exec(src)) !== null) {
    if (m.index > last) out.push(src.slice(last, m.index));
    const tag = m[1] as 'b' | 'code' | 'em';
    out.push(tag === 'b' ? <b key={'i' + key++}>{m[2]}</b> : tag === 'code' ? <code key={'i' + key++}>{m[2]}</code> : <em key={'i' + key++}>{m[2]}</em>);
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}
