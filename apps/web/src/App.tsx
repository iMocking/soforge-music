import { useCallback, useEffect, useRef } from 'react';
import { Outlet } from 'react-router-dom';
import { IconSprite } from './components/Icon';
import { Toasts } from './components/Toasts';
import { useAudioLevels } from './hooks/useAudioLevels';
import { notifyCatalogFailure, notifyStreamError } from './hooks/failureNotice';
import { usePlayerClock } from './hooks/usePlayerClock';
import { useToasts } from './hooks/useToasts';
import { AUDIO_ELEMENT_ID } from './lib/audioEngine';
import { useRouteMeta } from './router/useRouteMeta';
import { hydrateAuth, useAuthStore } from './store/authStore';
import { usePlayerStore } from './store/playerStore';
import { startPlaylistSync, stopPlaylistSync } from './store/playlistSync';
import { startQueueSync, stopQueueSync } from './store/queueSync';
import { useCatalogAudio } from './store/useCatalogAudio';

/**
 * 根布局（等价 Vue 的 App.vue 中 <RouterView />）：
 * 渲染全局图标 sprite 与子路由出口，并用最深匹配的 meta.title 统一驱动 document.title。
 *
 * 挂三件全站的事，共同点是「随根布局挂载一次，不随路由卸载」：
 *  - `#soAudio`：唯一的声音出口。放在根布局而不是播放器页，切到规范板也不会被卸载；
 *    验收脚本 / 控制台都能从 DOM 直接读到它（`window.__soforgeAudio`）。
 *    元素自带 `crossOrigin="anonymous"`：远端取流是跨域资源，一旦接上 WebAudio 图谱，
 *    非 CORS 模式下按规范只能输出纯静音。属性必须在任何 `load()` 之前生效，所以写在这里
 *    （`store/audioBind.ts` 的 `primeStreamCORS()` 仍保留，作为元素被换掉时的第二道保险）。
 *  - 传输时钟 `usePlayerClock`：它只负责出声与走时，卸载时只摘监听、**绝不停播**——
 *    声音的唯一开关是 `store.playing`。也正因如此它必须由布局而不是页面持有，
 *    否则切个页面音乐就停了。播放器页只读 store，谁挂载它都不影响出声。
 *  - 电平驱动的单一 rAF 循环（--lvl-* CSS 变量）；提示条宿主也在这一层，
 *    时钟在任何界面报「自动播放被拦」都弹得出来。
 *
 * 另外两件「只在根上做一次」的数据接线：
 *  - `useCatalogAudio()`：**必须排在 `usePlayerClock(...)` 之后**。同一次 `trackEpoch` 变更里
 *    effect 按声明顺序跑，时钟先把没有本地资产的曲目打成 `unsupported`，
 *    这个 hook 再把元素接到后端同源取流地址上。反过来挂会被空 src 覆盖，等于没声音。
 *  - 首次挂载打一次 `loadCatalog()`：后端缺席时它自己把失败形态记进 `catalog*`，
 *    曲库保持为空，不回落任何本地演示数据。
 *    失败由 `hooks/failureNotice` 给一次性说明，限流带上后端给的秒数、未连通指向后端。
 *    一次性 = 同一会话同一类别只弹一次，重渲染与重试失败都不会再刷屏。
 */
export default function App() {
  const { toasts, toast } = useToasts();
  const routeMeta = useRouteMeta();
  const title = routeMeta?.title;
  const authHydrated = useAuthStore((s) => s.hydrated);
  const signedIn = useAuthStore((s) => s.signedIn);
  const authSessionId = useAuthStore((s) => s.sessionId);
  const authUid = useAuthStore((s) => s.user?.id ?? 0);
  const lastEnded = useAuthStore((s) => s.lastEnded);
  const prevEndedRef = useRef<string | null>(null);

  /* 自动播放被策略拦截时的一次性说明：界面会诚实回到「已暂停」，不能显示正在播放却没声音 */
  const onAutoplayBlocked = useCallback(
    () => toast('浏览器拦住了自动播放 · 点一下播放键即可出声', 'play'),
    [toast],
  );

  /* 取流失败（429 / 源不可达 / 解码不了）的说明：去重在 failureNotice 里按「曲目 + 错误类型」做，
     所以重渲染、反复暂停起播都不会刷屏。秒数只能来自真实响应头，元素报错时给不出，就不写秒数。 */
  const onStreamError = useCallback((mediaErrCode: number, key: string) => {
    notifyStreamError({ key, mediaErrCode });
  }, []);

  useAudioLevels();
  usePlayerClock({ onAutoplayBlocked, onStreamError });
  /* 顺序契约：装载 → 补流，别把这两行调换 */
  useCatalogAudio();

  /* 曲库真源装载（幂等：store 内部有在飞去重 + 已成功判定 + 限流闸门）。
     失败不拦渲染，只补一条一次性口径：用户得知道曲库为什么还没加载出来。 */
  /* 登录会话恢复（token + 摘要）；有摘要时向 /me 复核，不阻塞首屏与播放 */
  useEffect(() => {
    void hydrateAuth();
  }, []);

  /* 队列同步随登录态启停：登录/恢复会话后启动，退出/过期/卸载时停表；本机队列始终保留 */
  useEffect(() => {
    if (!authHydrated) return;
    if (!signedIn) {
      stopQueueSync();
      return;
    }
    startQueueSync();
    return () => stopQueueSync();
  }, [authHydrated, signedIn, authSessionId]);

  /* 歌单同步随登录态启停；账号 id 变化（会话恢复补齐 user）时重启，以便给既有远端绑定补 owner 标记、
     按新账号隔离外账号歌单。本机歌单始终保留，退出/过期只停表不删数据 */
  useEffect(() => {
    if (!authHydrated) return;
    if (!signedIn) {
      stopPlaylistSync();
      return;
    }
    startPlaylistSync();
    return () => stopPlaylistSync();
  }, [authHydrated, signedIn, authSessionId, authUid]);

  /* 会话过期的一次性说明：只在「已有一个会话被 401/403 结束」时弹一次；
     游客撞 401 不会写 lastEnded（authStore.endSession 只在 hadSession 时落值），
     手动退出走 logout 的确认与 toast，不在这里重复提示。 */
  useEffect(() => {
    const prev = prevEndedRef.current;
    prevEndedRef.current = lastEnded;
    if (lastEnded === 'expired' && prev !== 'expired') {
      toast('登录已过期 · 本机队列、收藏与歌单仍保留，重新登录后继续同步', 'shield');
    }
  }, [lastEnded, toast]);

  useEffect(() => {
    void usePlayerStore
      .getState()
      .loadCatalog()
      .then((res) => {
        if (!res.ok) notifyCatalogFailure(res.failure);
      })
      /* loadCatalog 自己把失败收进 catalog*，这里只是补一句口径；真漏出 rejection 也不该冒到控制台 */
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (title !== undefined) document.title = title;
  }, [title]);

  return (
    <>
      <IconSprite />
      <audio
        id={AUDIO_ELEMENT_ID}
        className="so-audio"
        preload="auto"
        crossOrigin="anonymous"
        aria-hidden="true"
        tabIndex={-1}
      />
      <Outlet />
      <Toasts toasts={toasts} />
    </>
  );
}
