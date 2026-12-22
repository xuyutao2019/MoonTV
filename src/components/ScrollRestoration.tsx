'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';

/**
 * 页面滚动位置记忆
 *
 * 目标：从播放页/其他页「返回」时，回到之前浏览的位置，而不是页面最顶部。
 *
 * 思路：
 * - 每个路由（pathname + search）的滚动位置存到 sessionStorage；
 * - 用户滚动时持续记录当前路由的位置；
 * - 路由变化时：先把「离开的页面」的位置保存下来，再决定新页面滚到哪里；
 * - 浏览器后退/前进（popstate）时恢复目标路由记录的位置；
 * - 列表页（搜索页）数据是异步加载的，需等数据回来后才能恢复，
 *   因此恢复逻辑会轮询等待页面高度足够，并且用户一旦手动滚动就立即停止恢复。
 */

const STORAGE_KEY = 'moontv:scroll-positions:v1';
const MAX_ENTRIES = 40;
const MAX_RESTORE_TRIES = 60;
const RESTORE_INTERVAL = 40;

type ScrollMap = Record<string, number>;

/** 标记：本次跳转是「主动导航」（点击导航链接），到达后应回到页面顶部 */
let pendingScrollToTop = false;

const isBrowser = () => typeof window !== 'undefined';

const routeKeyOf = (pathname: string, search: string) => {
  const q = search ? (search.startsWith('?') ? search : `?${search}`) : '';
  return `${pathname}${q}`;
};

const currentRouteKey = () => {
  if (!isBrowser()) return '';
  return `${window.location.pathname}${window.location.search}`;
};

const readMap = (): ScrollMap => {
  if (!isBrowser()) return {};
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const map: ScrollMap = {};
    Object.entries(parsed as Record<string, unknown>).forEach(([k, v]) => {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        map[k] = v;
      }
    });
    return map;
  } catch {
    return {};
  }
};

const writeMap = (map: ScrollMap) => {
  if (!isBrowser()) return;
  try {
    const entries = Object.entries(map);
    const trimmed: ScrollMap = {};
    entries.slice(-MAX_ENTRIES).forEach(([k, v]) => {
      trimmed[k] = v;
    });
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 忽略存储异常（隐私模式 / 配额等）
  }
};

const savePosition = (key: string, top: number) => {
  if (!isBrowser() || !key) return;
  const map = readMap();
  map[key] = Math.max(0, Math.round(top));
  writeMap(map);
};

const scrollToTarget = (target: number) => {
  if (!isBrowser()) return;
  const maxScroll = Math.max(
    0,
    document.documentElement.scrollHeight - window.innerHeight
  );
  window.scrollTo(0, Math.min(target, maxScroll));
};

export default function ScrollRestoration() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const routeKey = routeKeyOf(pathname, search);

  const prevRouteRef = useRef<string | null>(null);
  const prevScrollRef = useRef(0);
  const restoringRef = useRef(false);
  const restoreTimerRef = useRef<number | null>(null);
  const popHandledRef = useRef(false);

  // 启动/关闭 popstate 标记（用于区分「浏览器前进后退」和「普通跳转」）
  useEffect(() => {
    if (!isBrowser()) return;

    const onPopState = () => {
      popHandledRef.current = true;
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // 记录用户滚动（并停止正在进行的恢复，避免和用户抢滚动条）
  useEffect(() => {
    if (!isBrowser()) return;

    const onScroll = () => {
      // 恢复过程中由代码触发的滚动一律忽略（不保存中间位置、不打断恢复）
      if (restoringRef.current) return;

      const key = currentRouteKey();
      if (key) {
        prevScrollRef.current = window.scrollY;
        savePosition(key, window.scrollY);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // 页面卸载前保存当前位置
  useEffect(() => {
    if (!isBrowser()) return;

    const flush = () => {
      const key = currentRouteKey();
      if (key) savePosition(key, window.scrollY);
    };

    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);

  // 点击导航链接（侧边栏 / 底部导航 / 头部链接）→ 主动导航，到达后回到顶部
  useEffect(() => {
    if (!isBrowser()) return;

    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const link = target.closest('a[href]') as HTMLAnchorElement | null;
      if (!link) return;
      const href = link.getAttribute('href') || '';
      if (!href || href.startsWith('http') || href.startsWith('#')) return;

      if (
        link.closest('[data-sidebar]') ||
        link.closest('[data-bottom-nav]') ||
        link.closest('header')
      ) {
        pendingScrollToTop = true;
      }
    };

    document.addEventListener('click', handleClick, true);
    return () => document.removeEventListener('click', handleClick, true);
  }, []);

  // 路由变化：决定新页面的滚动行为
  useEffect(() => {
    if (!isBrowser()) return;

    const fromPopState = popHandledRef.current;
    popHandledRef.current = false;
    const forceTop = pendingScrollToTop;
    pendingScrollToTop = false;

    const prevRoute = prevRouteRef.current;
    const prevScroll = prevScrollRef.current;

    // 1. 先把「离开的页面」的位置保存下来（前进/后退都一样）
    if (prevRoute && prevRoute !== routeKey && prevScroll > 0) {
      savePosition(prevRoute, prevScroll);
    }

    prevRouteRef.current = routeKey;

    // 取消上一次未完成的恢复
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }

    // 2. 第一次渲染：刷新页面时，如果本路由有记录则恢复（浏览器可能已经自动处理）
    if (prevRoute === null) {
      const saved = readMap()[routeKey] ?? 0;
      if (saved > 0) {
        restoringRef.current = true;
        let attempts = 0;
        const tick = () => {
          if (!restoringRef.current) return;
          if (attempts >= MAX_RESTORE_TRIES) {
            restoringRef.current = false;
            return;
          }
          attempts += 1;
          scrollToTarget(saved);
          restoreTimerRef.current = window.setTimeout(tick, RESTORE_INTERVAL);
        };
        tick();
      }
      prevScrollRef.current = window.scrollY;
      return;
    }

    if (prevRoute === routeKey) {
      prevScrollRef.current = window.scrollY;
      return;
    }

    // 3. 决定是否恢复：后退/前进恢复；普通前进（点击卡片等）回到顶部
    const saved = readMap()[routeKey] ?? 0;
    const shouldRestore = fromPopState && !forceTop && saved > 0;

    if (!shouldRestore) {
      // 新的页面：回到顶部
      restoringRef.current = false;
      window.scrollTo(0, 0);
      prevScrollRef.current = 0;
      savePosition(routeKey, 0);
      return;
    }

    // 恢复目标位置：数据异步加载时页面高度可能不够，轮询等待
    restoringRef.current = true;
    let attempts = 0;

    const tick = () => {
      if (!restoringRef.current) return;

      attempts += 1;
      scrollToTarget(saved);

      const maxScroll = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight
      );
      const reached = Math.abs(window.scrollY - Math.min(saved, maxScroll)) < 2;

      if ((reached && maxScroll >= saved) || attempts >= MAX_RESTORE_TRIES) {
        restoringRef.current = false;
        prevScrollRef.current = window.scrollY;
        return;
      }

      restoreTimerRef.current = window.setTimeout(tick, RESTORE_INTERVAL);
    };

    tick();

    return () => {
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
    };
  }, [routeKey]);

  return null;
}
