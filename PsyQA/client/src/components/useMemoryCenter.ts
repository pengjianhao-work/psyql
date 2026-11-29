import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchStudentMemoryCenter,
  fetchStudentMemoryCenterV2,
  StudentMemoryCenterData,
  StudentMemoryCenterDataV2
} from '../api';

/**
 * 记忆中心数据加载 hook：
 * - v1 + v2 并行加载，请求序号防止旧响应覆盖新响应；
 * - 画像 dirty / recomputing 时轮询（每 800ms，最长约 6 秒），变 ready 时给出提示；
 * - refresh() 合并连续删除等操作后的刷新。
 */
export function useMemoryCenter(userId: string, active: boolean) {
  const [data, setData] = useState<StudentMemoryCenterData | null>(null);
  const [dataV2, setDataV2] = useState<StudentMemoryCenterDataV2 | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);
  const seqRef = useRef(0);
  const pollRef = useRef<number | null>(null);
  const pollStartRef = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const refresh = useCallback((message?: string) => {
    if (message) setNotice(message);
    setTick((value) => value + 1);
    window.dispatchEvent(new CustomEvent('psyqa:memory-changed', { detail: { userId } }));
  }, [userId]);

  useEffect(() => {
    if (!active) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    fetchStudentMemoryCenter(userId)
      .then((result) => {
        if (seqRef.current !== seq) return;
        if (!result.settings || !Array.isArray(result.pendingCleanup)) throw new Error('接口尚未就绪');
        setData(result);
      })
      .catch(() => {
        if (seqRef.current === seq) setError('暂时无法加载记录，请稍后重试。');
      })
      .finally(() => {
        if (seqRef.current === seq) setLoading(false);
      });
    fetchStudentMemoryCenterV2(userId)
      .then((v2) => {
        if (seqRef.current === seq) setDataV2(v2);
      })
      .catch(() => { /* v2 不可用时分层视图留空 */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, userId, tick]);

  // 画像 dirty / recomputing 轮询：最多约 6 秒，ready 时提示
  useEffect(() => {
    if (!active || !dataV2) {
      stopPolling();
      return;
    }
    const portrait = dataV2.portrait;
    const needsPoll = portrait && (portrait.status === 'dirty' || portrait.status === 'recomputing' || portrait.dirtyDimensions.length > 0);
    if (!needsPoll) {
      stopPolling();
      return;
    }
    if (pollRef.current) return;
    pollStartRef.current = Date.now();
    pollRef.current = window.setInterval(() => {
      if (Date.now() - pollStartRef.current > 6000) {
        stopPolling();
        return;
      }
      fetchStudentMemoryCenterV2(userId)
        .then((v2) => {
          setDataV2((prev) => {
            if (!prev) return v2;
            const wasUpdating = prev.portrait && (prev.portrait.status !== 'ready' || prev.portrait.dirtyDimensions.length > 0);
            const nowReady = v2.portrait && v2.portrait.status === 'ready' && v2.portrait.dirtyDimensions.length === 0;
            if (wasUpdating && nowReady) setNotice('已根据你的修改更新');
            return v2;
          });
        })
        .catch(() => { /* 轮询失败等待下一拍 */ });
    }, 800);
    return stopPolling;
  }, [active, dataV2, userId, stopPolling]);

  useEffect(() => stopPolling, [stopPolling]);

  return {
    data,
    dataV2,
    loading,
    error,
    notice,
    setNotice,
    setError,
    refresh,
    reload: () => setTick((value) => value + 1)
  };
}
