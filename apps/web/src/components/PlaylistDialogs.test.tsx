import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryView } from './LibraryView';
import { Toasts } from './Toasts';
import { clearToasts, useToasts } from '../hooks/useToasts';
import { resetFavoritesBootstrap } from '../lib/favoritesSeed';
import { resetFailureNotices } from '../hooks/failureNotice';
import { resetPlayerStore } from '../test/utils';
import { resetAuthForTests, useAuthStore } from '../store/authStore';
import { selectCurrentTrack, usePlayerStore } from '../store/playerStore';
import { usePlaylistStore } from '../store/playlistStore';
import { resetPlaylistSyncForTests, usePlaylistSyncStore } from '../store/playlistSync';

/**
 * 音乐库「我的歌单」相关界面：
 *  - 管理对话框（改名 / 调序 / 移出 / 缺失 key / 清空 / 删除二次确认）；
 *  - 添加到歌单对话框（选择已有 / 重复提示 / 新建并加入）；
 *  - 同步状态条（相位文案与「重试」钮只在可重试相位出现）；
 *  - 播放行动作先关闭对话框（视图会切到「正在播放」）。
 */

function Harness() {
  const { toasts, toast } = useToasts();
  return (
    <>
      <LibraryView toast={toast} />
      <Toasts toasts={toasts} />
    </>
  );
}

function toastTexts(): string[] {
  return Array.from(document.querySelectorAll('.toast span')).map((el) => el.textContent ?? '');
}

function newPlaylist(name: string, keys: string[] = []): string {
  const id = usePlaylistStore.getState().createPlaylist(name, { keys });
  if (!id) throw new Error('fixture playlist creation failed');
  return id;
}

beforeEach(() => {
  localStorage.clear();
  resetPlayerStore();
  usePlaylistStore.getState().resetLibrary();
  resetFavoritesBootstrap();
  resetAuthForTests({ clearStorage: true });
  resetPlaylistSyncForTests();
  resetFailureNotices();
  clearToasts();
  vi.unstubAllGlobals();
});

afterEach(() => {
  act(() => {
    resetPlaylistSyncForTests();
    resetAuthForTests({ clearStorage: true });
  });
  vi.unstubAllGlobals();
});

describe('歌单管理对话框', () => {
  it('改名校验、曲目调序/移出、缺失 key 保留、清空与删除二次确认（含墓碑）', () => {
    const id = newPlaylist('深夜写码', ['t1', 't2', 'ghost:1']);
    render(<Harness />);

    const manageBtn = screen.getByRole('button', { name: '管理歌单' });
    expect(manageBtn).toHaveAttribute('title', '管理歌单 · 深夜写码');
    fireEvent.click(manageBtn);

    let dlg = screen.getByRole('dialog', { name: '深夜写码' });
    expect(dlg).toHaveAttribute('data-modal-layer', 'true');
    expect(document.querySelector('#plmSummary')?.textContent).toBe('自建歌单 · 共 3 首');

    /* 缺失 key 仍是一行，说明同步时仍会保留；未解析曲目也不显示播放按钮 */
    const rows = within(dlg).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.querySelector('.pl-row__title')?.textContent).toBe('云海尽处');
    expect(within(rows[0] as HTMLElement).getByRole('button', { name: '播放 云海尽处' })).toBeInTheDocument();
    expect(rows[2]?.textContent).toContain('不在当前曲库');
    expect(rows[2]?.textContent).toContain('ghost:1 · 同步时仍会保留');
    expect(within(rows[2] as HTMLElement).queryByRole('button', { name: /播放/ })).toBeNull();
    expect(within(rows[2] as HTMLElement).getByRole('button', { name: '从歌单移除 ghost:1' })).toBeInTheDocument();

    /* 首行上移禁用、末行下移禁用 */
    expect(within(dlg).getByRole('button', { name: '上移 云海尽处' })).toBeDisabled();
    expect(within(dlg).getByRole('button', { name: '下移 云海尽处' })).toBeEnabled();
    expect(within(dlg).getByRole('button', { name: '下移 ghost:1' })).toBeDisabled();

    /* 改名校验：空名 / 超长 / 同名不发变更 */
    const nameInput = within(dlg).getByLabelText('歌单名称') as HTMLInputElement;
    expect(nameInput.value).toBe('深夜写码');

    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }));
    expect(within(dlg).getByText('歌单名称不能为空')).toBeInTheDocument();
    expect(usePlaylistStore.getState().playlists[0]?.name).toBe('深夜写码');

    fireEvent.change(nameInput, { target: { value: '长'.repeat(41) } });
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }));
    expect(within(dlg).getByText('歌单名称最长 40 字')).toBeInTheDocument();
    expect(usePlaylistStore.getState().playlists[0]?.name).toBe('深夜写码');

    fireEvent.change(nameInput, { target: { value: '通勤' } });
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }));
    expect(usePlaylistStore.getState().playlists[0]?.name).toBe('通勤');
    expect(toastTexts()).toContain('已重命名歌单 · 通勤');
    dlg = screen.getByRole('dialog', { name: '通勤' });

    /* 同名再保存不重复提示 */
    fireEvent.click(within(dlg).getByRole('button', { name: '保存' }));
    expect(toastTexts().filter((t) => t === '已重命名歌单 · 通勤')).toHaveLength(1);

    /* 下移第一首：key 顺序交换 + 提示新位置 */
    fireEvent.click(within(dlg).getByRole('button', { name: '下移 云海尽处' }));
    expect(usePlaylistStore.getState().playlists[0]?.keys).toEqual(['t2', 't1', 'ghost:1']);
    expect(toastTexts()).toContain('已调整歌单顺序 · 第 2 位');
    expect(within(dlg).getAllByRole('listitem')[0]?.getAttribute('data-key')).toBe('t2');

    /* 移出缺失 key 与曲目 */
    fireEvent.click(within(dlg).getByRole('button', { name: '从歌单移除 ghost:1' }));
    expect(usePlaylistStore.getState().playlists[0]?.keys).toEqual(['t2', 't1']);
    expect(toastTexts()).toContain('已从歌单移除 · ghost:1');

    fireEvent.click(within(dlg).getByRole('button', { name: '从歌单移除 长街灯雨' }));
    expect(usePlaylistStore.getState().playlists[0]?.keys).toEqual(['t1']);
    expect(toastTexts()).toContain('已从歌单移除 · 长街灯雨');

    /* 清空：同一对话框内切到确认面板；取消返回管理面并保留曲目 */
    fireEvent.click(within(dlg).getByRole('button', { name: '清空曲目' }));
    dlg = screen.getByRole('dialog', { name: '清空曲目' });
    expect(document.querySelector('#plmSummary')?.textContent).toBe('清空《通勤》里的全部曲目？歌单本身会保留。');
    expect(within(dlg).queryByLabelText('歌单名称')).toBeNull();
    fireEvent.click(within(dlg).getByRole('button', { name: '取消' }));
    dlg = screen.getByRole('dialog', { name: '通勤' });
    expect(usePlaylistStore.getState().playlists[0]?.keys).toEqual(['t1']);
    expect((within(dlg).getByLabelText('歌单名称') as HTMLInputElement).value).toBe('通勤');

    fireEvent.click(within(dlg).getByRole('button', { name: '清空曲目' }));
    dlg = screen.getByRole('dialog', { name: '清空曲目' });
    fireEvent.click(within(dlg).getByRole('button', { name: '确认清空' }));
    expect(usePlaylistStore.getState().playlists[0]?.keys).toEqual([]);
    expect(toastTexts()).toContain('已清空歌单 · 通勤');
    dlg = screen.getByRole('dialog', { name: '通勤' });
    expect(within(dlg).getByText('这张歌单还没有曲目')).toBeInTheDocument();
    expect(within(dlg).getByRole('button', { name: '播放全部' })).toBeDisabled();
    expect(within(dlg).getByRole('button', { name: '清空曲目' })).toBeDisabled();

    /* 删除：带远端绑定时登记墓碑，确认后关闭对话框 */
    act(() => {
      usePlaylistStore.getState().setPlaylistRemote(id, { remoteId: 77 });
    });
    fireEvent.click(within(dlg).getByRole('button', { name: '删除歌单' }));
    dlg = screen.getByRole('dialog', { name: '删除歌单' });
    expect(document.querySelector('#plmSummary')?.textContent).toBe(
      '删除《通勤》？本机与服务端上的这份歌单都会删除，曲目本身不受影响。',
    );
    fireEvent.click(within(dlg).getByRole('button', { name: '取消' }));
    expect(usePlaylistStore.getState().playlists).toHaveLength(1);

    dlg = screen.getByRole('dialog', { name: '通勤' });
    fireEvent.click(within(dlg).getByRole('button', { name: '删除歌单' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(usePlaylistStore.getState().playlists).toHaveLength(0);
    expect(usePlaylistStore.getState().playlistTombstones.map((t) => t.remoteId)).toEqual([77]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toastTexts()).toContain('已删除歌单 · 通勤');
  });

  it('Esc 关闭对话框并把焦点还给管理按钮', () => {
    newPlaylist('深夜写码');
    render(<Harness />);
    const manageBtn = screen.getByRole('button', { name: '管理歌单' });
    manageBtn.focus();
    fireEvent.click(manageBtn);
    const dlg = screen.getByRole('dialog', { name: '深夜写码' });
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(manageBtn).toHaveFocus();
  });

  it('行内播放与播放全部先关闭对话框；全是缺失 key 时提示不可播', () => {
    newPlaylist('深夜写码', ['t1', 't2']);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '管理歌单' }));
    let dlg = screen.getByRole('dialog', { name: '深夜写码' });
    fireEvent.click(within(dlg).getByRole('button', { name: '播放 云海尽处' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(usePlayerStore.getState().view).toBe('now');
    expect(selectCurrentTrack(usePlayerStore.getState())?.id).toBe('t1');

    fireEvent.click(screen.getByRole('button', { name: '管理歌单' }));
    dlg = screen.getByRole('dialog', { name: '深夜写码' });
    fireEvent.click(within(dlg).getByRole('button', { name: '播放全部' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const s = usePlayerStore.getState();
    expect(s.order.map((oi) => s.tracks[oi]?.id)).toEqual(['t1', 't2']);
    expect(selectCurrentTrack(s)?.id).toBe('t1');
    expect(toastTexts()).toContain('播放全部 · 深夜写码（2 首）');

    /* 只剩缺失 key：播放全部按钮仍可点，但老实提示没有可播曲目且不关对话框 */
    let id = '';
    act(() => {
      id = newPlaylist('空壳', []);
      usePlaylistStore.getState().setPlaylistKeys(id, ['ghost:2']);
    });
    const manageButtons = screen.getAllByRole('button', { name: '管理歌单' });
    fireEvent.click(manageButtons[1] as HTMLElement);
    dlg = screen.getByRole('dialog', { name: '空壳' });
    fireEvent.click(within(dlg).getByRole('button', { name: '播放全部' }));
    expect(toastTexts()).toContain('这里还没有可播放的曲目');
    expect(screen.getByRole('dialog', { name: '空壳' })).toBeInTheDocument();
  });
});

describe('添加到歌单对话框', () => {
  it('空态、新建校验与新建并加入；已有歌单可点选、重复只提示不重复添加', () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: '加入歌单 云海尽处' }));
    let dlg = screen.getByRole('dialog', { name: '添加到歌单' });
    expect(dlg).toHaveAttribute('data-modal-layer', 'true');
    expect(document.querySelector('#addPlTrack')?.textContent).toBe('云海尽处');
    expect(within(dlg).getByRole('group', { name: '自建歌单' })).toBeInTheDocument();
    expect(within(dlg).getByText('还没有自建歌单，可以在下面新建一张。')).toBeInTheDocument();
    expect(usePlaylistStore.getState().playlists).toHaveLength(0);

    /* 新建校验：空名 / 超长 */
    const input = within(dlg).getByLabelText('新建歌单并加入') as HTMLInputElement;
    fireEvent.click(within(dlg).getByRole('button', { name: '新建并加入' }));
    expect(within(dlg).getByText('歌单名称不能为空')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '长'.repeat(41) } });
    fireEvent.click(within(dlg).getByRole('button', { name: '新建并加入' }));
    expect(within(dlg).getByText('歌单名称最长 40 字')).toBeInTheDocument();
    expect(usePlaylistStore.getState().playlists).toHaveLength(0);

    fireEvent.change(input, { target: { value: '通勤' } });
    fireEvent.click(within(dlg).getByRole('button', { name: '新建并加入' }));
    expect(toastTexts()).toContain('已新建歌单并加入 · 通勤');
    expect(input.value).toBe('');
    const created = usePlaylistStore.getState().playlists.find((p) => p.name === '通勤');
    expect(created?.keys).toEqual(['t1']);
    const pick = within(dlg).getByRole('button', { name: /通勤/ });
    expect(pick).toHaveAttribute('aria-pressed', 'true');
    expect(pick.textContent).toContain('已在歌单');
    expect(within(dlg).queryByText('还没有自建歌单，可以在下面新建一张。')).toBeNull();

    /* 再点已在其中：只提示，不重复添加 */
    fireEvent.click(pick);
    expect(toastTexts()).toContain('《通勤》里已有这首');
    expect(usePlaylistStore.getState().playlists.find((p) => p.id === created?.id)?.keys).toEqual(['t1']);

    /* 换一首歌：未在歌单的项显示曲目数，点选后加入并变已选 */
    fireEvent.click(within(dlg).getByRole('button', { name: '完成' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    let emptyId = '';
    act(() => {
      emptyId = newPlaylist('空单', []);
    });
    fireEvent.click(screen.getByRole('button', { name: '加入歌单 长街灯雨' }));
    dlg = screen.getByRole('dialog', { name: '添加到歌单' });
    const emptyPick = within(dlg).getByRole('button', { name: /空单/ });
    expect(emptyPick).not.toHaveAttribute('aria-pressed');
    expect(emptyPick.textContent).toContain('0 首');
    const commutePick = within(dlg).getByRole('button', { name: /通勤/ });
    expect(commutePick).not.toHaveAttribute('aria-pressed');
    expect(commutePick.textContent).toContain('1 首');

    fireEvent.click(emptyPick);
    expect(toastTexts()).toContain('已加入《空单》');
    expect(usePlaylistStore.getState().playlists.find((p) => p.id === emptyId)?.keys).toEqual(['t2']);
    expect(within(dlg).getByRole('button', { name: /空单/ })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(commutePick);
    expect(toastTexts()).toContain('已加入《通勤》');
    expect(usePlaylistStore.getState().playlists.find((p) => p.name === '通勤')?.keys).toEqual(['t1', 't2']);

    /* 点背景关闭 */
    fireEvent.click(document.querySelector('#addPlBackdrop') as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('歌单同步状态条', () => {
  it('仅登录后显示；各相位文案与「重试」钮只在可重试相位出现', () => {
    render(<Harness />);
    expect(document.querySelector('.pl-sync')).toBeNull();

    act(() => {
      useAuthStore.setState({ signedIn: true });
    });
    expect(document.querySelector('.pl-sync')).toBeNull();

    const cases: Array<{ phase: 'pulling' | 'pushing' | 'pending' | 'synced' | 'offline' | 'rate-limited' | 'error'; error: string; label: string; retry: boolean }> = [
      { phase: 'pulling', error: '', label: '正在同步歌单…', retry: false },
      { phase: 'pushing', error: '', label: '正在保存歌单…', retry: false },
      { phase: 'pending', error: '', label: '正在保存歌单…', retry: false },
      { phase: 'synced', error: '', label: '歌单已同步', retry: false },
      { phase: 'offline', error: '连不上音源服务', label: '离线 · 歌单保存在本机', retry: true },
      { phase: 'rate-limited', error: '请求过于频繁', label: '同步被限流 · 稍后重试', retry: true },
      { phase: 'error', error: '服务开小差', label: '同步失败 · 服务开小差', retry: true },
      { phase: 'error', error: '', label: '同步失败 · 请重试', retry: true },
    ];
    for (const c of cases) {
      act(() => {
        usePlaylistSyncStore.setState({ phase: c.phase, error: c.error });
      });
      const bar = document.querySelector('.pl-sync') as HTMLElement;
      expect(bar).not.toBeNull();
      expect(bar.getAttribute('data-phase')).toBe(c.phase);
      expect(bar.querySelector('.pl-sync-label')?.textContent).toBe(c.label);
      expect(bar.querySelector('.pl-sync-retry') !== null).toBe(c.retry);
    }

    /* 未登录即使有相位也不显示；停表态无文案 */
    act(() => {
      usePlaylistSyncStore.setState({ phase: 'error', error: '服务开小差' });
      useAuthStore.setState({ signedIn: false });
    });
    expect(document.querySelector('.pl-sync')).toBeNull();
    act(() => {
      useAuthStore.setState({ signedIn: true });
      usePlaylistSyncStore.setState({ phase: 'stopped', error: '' });
    });
    expect(document.querySelector('.pl-sync')).toBeNull();
  });
});
