/**
 * MeowCan - CanMusic Web Main Entry Point
 */

import { parseVos, secondsToMusicTick, tickToSeconds, type VosSongData, type PlayableNote } from './parser/vos';
import { AudioEngine } from './audio/synth';
import { soundFontUnavailableReason } from './audio/soundfont';
import { fetchSoundFontCatalog, type SoundFontPack } from './audio/soundfont-catalog';
import {
  importLocalSoundFont, isLocalSoundFont, isSoundFontStored,
  listLocalSoundFonts, storeDownloadedSoundFont,
} from './audio/local-soundfonts';
import { JudgmentEngine, type HitResult } from './game/judgment';
import { judgmentSfx } from './game/judgment-sfx';
import { isMetalLayout, type SkinId } from './game/skin';
import { CanMusicRenderer, type PlaylistItemDisplay } from './game/renderer';
import { createResultData, getRoundOutcome, type RoundOutcome } from './game/result-view';
import { RoundLifecycle } from './game/round-state';
import { canSubmitLeaderboardScore } from './game/leaderboard-eligibility';
import { resolveNowPlayingMetadata } from './game/now-playing';
import { calculateRoundEndSec } from './game/round-timing';
import { VisualClock } from './game/visual-clock';
import { PracticeLoop } from './game/practice-loop';
import { isStageResize } from './game/stage-resize';
import { downloadChart } from './game/chart-exporter';
import { SongVosDownloads } from './song-vos-downloads';
import { AuthController } from './auth-ui';
import { LeaderboardController } from './leaderboard-ui';
import { ScoreOvertakeController } from './score-overtake-ui';
import { initializeAssetCache, isAssetCached, requestPersistentStorage } from './asset-cache';
import {
  DEFAULT_LANE_KEYS, bindingsToLaneMap, isLaneKeyBindings, keyLabel,
  type LaneKeyBinding
} from './game/key-bindings';

export interface SongCatalogItem {
  id: number;
  filename: string;
  genre: string;
  title: string;
  artist: string;
  charter: string;
  level: number;
  durationSec: number;
  notes: number;
  popularity: number;
  format?: string;
}

type SongTab = 'catalog' | 'popular-mine' | 'popular-global' | 'favorites' | 'playlist';
type SongSort = 'id' | 'title' | 'level' | 'popularity' | 'duration';
type PopularTab = 'popular-mine' | 'popular-global';
type PopularStats = { counts: Map<number, number>; leaders: Map<number, string> };
const CATALOG_URL = '/api/songs?limit=10000&sort=id&order=asc';
const CATALOG_CACHE = 'meowcan-catalog-v1';
const CATALOG_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
const PREFETCH_VOS_LIMIT = 12;
const PREFETCH_LEADERBOARD_LIMIT = 100;

class CanMusicGame {
  private renderer: CanMusicRenderer;
  private audio: AudioEngine;
  private judgment: JudgmentEngine;
  private auth = new AuthController();
  private leaderboard = new LeaderboardController();
  private scoreOvertakes = new ScoreOvertakeController();

  private currentSong: VosSongData | null = null;
  private currentSongId: number | null = null;
  private currentSongFilename: string | null = null;
  private catalog: SongCatalogItem[] = [];
  private playlist: SongCatalogItem[] = [];
  private currentPlaylistIndex = 0;
  private catalogOnline = false;
  private catalogRequest: Promise<SongCatalogItem[]> | null = null;
  private songDownloads = new SongVosDownloads();
  private selectionPrefetchTimer: ReturnType<typeof setTimeout> | null = null;

  // Selection & Modal States
  private selectedCatalogIds: Set<number> = new Set();
  private favorites: Set<number> = new Set();
  private currentTab: SongTab = 'catalog';
  private currentUserId: number | null = null;
  private popularCounts = new Map<number, number>();
  private popularLeaders = new Map<number, string>();
  private popularCache = new Map<PopularTab, PopularStats>();
  private popularPending = new Map<PopularTab, Promise<Array<{ songId: number; playCount: number; topPlayerName: string | null }>>>();
  private popularRequestId = 0;
  private popularMessage = '';
  private previousSort: { column: SongSort; ascending: boolean } | null = null;
  private activeDifficultyFilters: Set<number> = new Set();
  private searchKeyword = '';
  private sortColumn: SongSort = 'level';
  private sortAscending = true;
  private filteredCatalog: SongCatalogItem[] = [];
  private visibleRowCount = 100;
  private lastSelectedRowIndex = -1;
  private selectedPlaylistIndices: Set<number> = new Set();
  private lastSelectedPlaylistIndex = -1;

  private isAutoPlay = false;
  private roundUsedAutoPlay = false;
  private practiceEnabled = false;
  private roundIsPractice = false;
  private practicePaused = false;
  private practicePauseRenderedTime = Number.NaN;
  private practicePauseRenderedGear = -1;
  private practiceRate = 1;
  private practiceLoop = new PracticeLoop();
  private practiceLoopError = '';
  private practiceDrag: { pointerId: number; y: number; tick: number; wasPaused: boolean } | null = null;
  private practicePositionEl: HTMLElement | null = null;
  private practiceSeekEl: HTMLInputElement | null = null;
  private isRunning = false;
  private isAudioUnlocked = false;
  private isPreparingRound = false;
  private isSkinLoading = false;
  private isBootReady = false;
  private isAudioSourceLoading = false;
  private preferredAudioSource: 'procedural' | 'soundfont' = loadAudioSourcePreference();
  private judgmentSfxEnabled = loadJudgmentSfxPreference();
  private preferredSoundFontId: string | null = loadSoundFontPreference();
  private soundFonts: SoundFontPack[] = [];
  private round = new RoundLifecycle();
  private roundEndSec = 0;
  private visualClock = new VisualClock();
  private loadRequestId = 0;

  // Key tracking to prevent key repeat
  private activeKeys: Map<string, number> = new Map();
  private autoReleases: Map<number, number> = new Map();
  private laneKeys: LaneKeyBinding[] = DEFAULT_LANE_KEYS.map(binding => ({ ...binding }));
  private laneKeyMap: ReadonlyMap<string, number> = bindingsToLaneMap(this.laneKeys);
  private capturingLane: number | null = null;

  private isLanePressed(lane: number): boolean {
    for (const pressedLane of this.activeKeys.values()) {
      if (pressedLane === lane) return true;
    }
    return false;
  }

  constructor() {
    this.renderer = new CanMusicRenderer();
    this.audio = new AudioEngine();
    this.judgment = new JudgmentEngine();
  }

  public async start(): Promise<void> {
    const container = document.getElementById('game-canvas-container')!;
    const initialBounds = container.getBoundingClientRect();
    this.setNowPlayingTitle('正在准备游戏资源…');
    this.updateBootLoading(2, '正在初始化游戏…', '准备渲染器和基础音效');
    let textureProgress = 0;
    let audioReady = false;
    const syncBootProgress = (asset = '') => {
      const percent = 5 + textureProgress * 78 + (audioReady ? 10 : 0);
      this.updateBootLoading(percent, '正在加载游戏资源…', asset || '正在读取基础音效');
    };
    await Promise.all([
      this.renderer.init({
        container,
        width: initialBounds.width || this.renderer.getLayout().stageWidth,
        height: initialBounds.height || this.renderer.getLayout().stageHeight,
        onProgress: (loaded, total, asset) => {
          textureProgress = total > 0 ? loaded / total : 0;
          syncBootProgress(asset.split('/').pop());
        }
      }),
      this.audio.preload().then(() => {
        audioReady = true;
        syncBootProgress('基础音效已就绪');
      })
    ]);
    this.updateBootLoading(94, '正在建立游戏界面…', '资源已加载，正在恢复设置');
    this.renderNowPlaying(null, null);
    const savedSkin = localStorage.getItem('meowcan.noteSkin');
    if (savedSkin === 'base0' || savedSkin === 'base1') {
      this.renderer.setNoteSkin(savedSkin);
    }
    // A shareable trial link must not overwrite the player's preferred cabinet.
    const savedCanSkin = new URLSearchParams(location.search).get('skin') === 'prism'
      ? 'prism' : localStorage.getItem('meowcan.skin');
    if (savedCanSkin === 'metallic' || savedCanSkin === 'mobile') this.renderer.setSkin(savedCanSkin);
    if (savedCanSkin === 'prism') {
      try {
        await this.renderer.preparePrism();
        this.renderer.setSkin('prism');
      } catch (error) {
        // A missing optional skin must not block startup (e.g. offline).
        console.warn('[MeowCan] Prism unavailable; using classic.', error);
        this.updateStatus('棱镜资源暂时不可用，已切回粉色机台');
      }
    }
    try {
      const savedColor = JSON.parse(localStorage.getItem('meowcan.skinColor') || 'null');
      if (savedColor && typeof savedColor === 'object') this.renderer.setSkinColor(savedColor);
    } catch { /* Ignore invalid saved settings. */ }
    document.body.dataset.skin = this.renderer.getSkin();
    try {
      const savedSpeed = localStorage.getItem('meowcan.speedGear');
      if (savedSpeed) {
        const gear = parseInt(savedSpeed, 10);
        if (gear >= 1 && gear <= 14) {
          this.renderer.setSpeed(gear);
        }
      }
    } catch {
      // ignore
    }
    // Tablets report fractional, jittering content sizes while the URL bar,
    // scrollbars or split view settle. Rebuilding the WebGL surface for those
    // sub-pixel changes clears the buffer and flashes, so only follow real
    // resizes and repaint immediately before the browser composites the frame.
    let appliedSize = { width: initialBounds.width, height: initialBounds.height };
    new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const next = { width, height };
      if (!isStageResize(next, appliedSize)) return;
      appliedSize = next;
      this.renderer.resize(width, height);
      this.renderer.getApp().render();
    }).observe(container);

    if (import.meta.env.DEV && (new URLSearchParams(location.search).has('preview') || new URLSearchParams(location.search).has('dev'))) {
      const { DevPreviewController } = await import('./dev-preview');
      await new DevPreviewController(this.renderer).init();
      if (new URLSearchParams(location.search).has('capture')) {
        this.renderer.getApp().render();
        this.finishBootLoading();
        return;
      }
      this.renderer.startLoop(() => {});
      this.finishBootLoading();
      return;
    }

    this.loadKeyBindings();
    this.initKeySettings();
    this.initSkinColorSettings();
    this.initJudgmentSfxSettings();
    await this.initAudioSettings();
    this.initSongSelectModal();
    this.setupPortraitModalPlacement();
    this.leaderboard.init();
    this.scoreOvertakes.init();
    void this.warmPopularSongs('popular-global');
    this.auth.onSessionChange(user => {
      this.leaderboard.setUser(user);
      this.scoreOvertakes.setUser(user);
      if (user && this.playlist.length > 0) this.prefetchPlaylistLeaderboards();
      if (this.currentUserId !== (user?.id ?? null)) {
        this.popularCache.delete('popular-mine');
        this.popularPending.delete('popular-mine');
      }
      this.currentUserId = user?.id ?? null;
      if (user) void this.warmPopularSongs('popular-mine');
      else if (this.currentTab === 'popular-mine') void this.loadPopularSongs();
    });
    // Cache per-frame practice widgets once; querying them in the loop is wasteful.
    this.practicePositionEl = document.getElementById('practice-position');
    this.practiceSeekEl = document.getElementById('practice-seek') as HTMLInputElement | null;
    // The visual clock must be running before controls can start the audio clock.
    this.renderer.startLoop((deltaSec, frameMs) => this.gameLoop(deltaSec, frameMs));
    this.updateBootLoading(97, '正在载入曲库…', '游戏引擎已就绪');
    await Promise.all([this.auth.init(), this.loadCatalog()]);
    this.setupEventListeners();
    this.isBootReady = true;
    this.syncArcadeControls();
    this.updateBootLoading(100, '准备完成', '可以开始演奏了');
    this.finishBootLoading();
    this.scoreOvertakes.setBlocked(false);

    if (new URLSearchParams(location.search).has('modal')) {
      document.getElementById('song-modal')?.classList.add('active');
    }
  }

  private updateBootLoading(percent: number, status: string, detail: string): void {
    const progress = document.getElementById('boot-loading-progress') as HTMLProgressElement | null;
    const statusEl = document.getElementById('boot-loading-status');
    const detailEl = document.getElementById('boot-loading-detail');
    if (progress) progress.value = Math.max(0, Math.min(100, percent));
    if (statusEl) statusEl.textContent = status;
    if (detailEl) detailEl.textContent = detail;
  }

  private finishBootLoading(): void {
    document.querySelector('main.arcade-shell')?.removeAttribute('inert');
    document.getElementById('boot-loading')?.classList.add('ready');
  }

  public showBootFailure(error: unknown): void {
    console.error('Game start failed:', error);
    const overlay = document.getElementById('boot-loading');
    const retry = document.getElementById('boot-loading-retry') as HTMLButtonElement | null;
    overlay?.classList.add('error');
    this.updateBootLoading(0, '资源加载失败', error instanceof Error ? error.message : '请检查资源后重试');
    retry?.classList.remove('hidden');
    if (retry) retry.onclick = () => location.reload();
  }

  private async loadCatalog(): Promise<void> {
    this.catalogOnline = false;
    try {
      const cached = await this.readCachedCatalog();
      if (cached) {
        this.catalog = cached.items;
        this.catalogOnline = true;
        if (Date.now() - cached.cachedAt > CATALOG_REFRESH_MS) {
          void this.fetchAndCacheCatalog().catch(error => console.warn('Could not refresh song catalog:', error));
        }
      } else {
        try {
          this.catalog = await this.fetchAndCacheCatalog();
          this.catalogOnline = true;
        } catch (apiError) {
          console.warn('Song API unavailable; using the built-in catalog.', apiError);
          const response = await fetch('/songs.json', { signal: AbortSignal.timeout(8_000) });
          if (!response.ok) throw new Error(`offline catalog request failed (${response.status})`);
          this.catalog = await response.json();
        }
      }

      if (this.catalogOnline) {
        this.restorePlaylist();
        this.syncPlaylistToRenderer();
        if (this.playlist.length > 0) this.prefetchPlaylistLeaderboards();
        this.prefetchSongs(this.playlistWindow());
        if (this.playlist.length > 0) await this.loadCurrentPlaylistItem(false);
      }
      this.applyFilters();
    } catch (e) {
      console.warn('Could not load song catalog:', e);
    }
  }

  private async fetchAndCacheCatalog(): Promise<SongCatalogItem[]> {
    if (this.catalogRequest) return this.catalogRequest;
    const request = (async () => {
      const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw new Error(`API catalog request failed (${response.status})`);
      const page = await response.json() as { items?: SongCatalogItem[] };
      if (!Array.isArray(page.items)) throw new Error('Song API returned an invalid catalog');
      void this.cacheCatalog(page.items);
      return page.items;
    })();
    this.catalogRequest = request;
    try {
      return await request;
    } finally {
      if (this.catalogRequest === request) this.catalogRequest = null;
    }
  }

  private async cacheCatalog(items: SongCatalogItem[]): Promise<void> {
    if (typeof caches === 'undefined') return;
    try {
      const response = new Response(JSON.stringify({ items }), {
        headers: { 'Content-Type': 'application/json', 'X-MeowCan-Cached-At': String(Date.now()) }
      });
      await (await caches.open(CATALOG_CACHE)).put(CATALOG_URL, response);
    } catch {
      // Browser storage is optional.
    }
  }

  private async readCachedCatalog(): Promise<{ items: SongCatalogItem[]; cachedAt: number } | null> {
    if (typeof caches === 'undefined') return null;
    try {
      const response = await (await caches.open(CATALOG_CACHE)).match(CATALOG_URL);
      if (!response) return null;
      const page = await response.json() as { items?: SongCatalogItem[] };
      if (!Array.isArray(page.items)) return null;
      return { items: page.items, cachedAt: Number(response.headers.get('X-MeowCan-Cached-At')) || 0 };
    } catch {
      return null;
    }
  }

  // --- Modal & Search / Playlist Implementation ---

  private initSongSelectModal(): void {
    // Load favorites from localStorage
    try {
      const savedFavs = localStorage.getItem('meowcan.favorites');
      if (savedFavs) {
        const parsed = JSON.parse(savedFavs);
        if (Array.isArray(parsed)) {
          this.favorites = new Set(parsed);
        }
      }
    } catch {
      // ignore
    }

    // Tabs
    const tabBtns = document.querySelectorAll('.win-tab-btn');
    tabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = (btn as HTMLElement).dataset.tab as SongTab;
        this.switchTab(tab);
        this.audio.playSfx('click');
      });
    });

    // Difficulty Checkboxes
    const diffCbs = document.querySelectorAll('.diff-cb') as NodeListOf<HTMLInputElement>;
    diffCbs.forEach(cb => {
      cb.addEventListener('change', () => {
        const val = parseInt(cb.value, 10);
        if (cb.checked) {
          this.activeDifficultyFilters.add(val);
        } else {
          this.activeDifficultyFilters.delete(val);
        }
        this.applyFilters();
      });
    });

    // Search input
    const searchInput = document.getElementById('modal-search-input') as HTMLInputElement | null;
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        this.searchKeyword = searchInput.value.trim().toLowerCase();
        this.applyFilters();
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          this.searchKeyword = searchInput.value.trim().toLowerCase();
          this.applyFilters();
        }
      });
    }

    const btnSearchGo = document.getElementById('btn-search-go');
    if (btnSearchGo && searchInput) {
      btnSearchGo.addEventListener('click', () => {
        this.searchKeyword = searchInput.value.trim().toLowerCase();
        this.applyFilters();
      });
    }

    const btnSearchClean = document.getElementById('btn-search-clean');
    if (btnSearchClean && searchInput) {
      btnSearchClean.addEventListener('click', () => {
        searchInput.value = '';
        this.searchKeyword = '';
        this.applyFilters();
      });
    }

    // Table Header Sort Clicks
    const sortHeaders = document.querySelectorAll('.win-table th.sortable');
    sortHeaders.forEach(th => {
      th.addEventListener('click', () => {
        if (this.currentTab === 'popular-global') return;
        const col = (th as HTMLElement).dataset.sort as 'id' | 'title' | 'level' | 'popularity' | 'duration';
        if (this.sortColumn === col) {
          this.sortAscending = !this.sortAscending;
        } else {
          this.sortColumn = col;
          this.sortAscending = col === 'title' || col === 'id';
        }
        this.updateSortIndicators();
        this.applyFilters();
      });
    });

    // Infinite scroll for catalog table
    const catalogViewport = document.getElementById('catalog-viewport');
    if (catalogViewport) {
      catalogViewport.addEventListener('scroll', () => {
        if (catalogViewport.scrollTop + catalogViewport.clientHeight >= catalogViewport.scrollHeight - 150) {
          if (this.visibleRowCount < this.filteredCatalog.length) {
            this.visibleRowCount += 80;
            this.renderCatalogTable(false);
          }
        }
      });
    }

    // Delegated row listeners avoid allocating thousands of closures for large lists.
    const songTableBody = document.getElementById('song-table-body');
    if (songTableBody) {
      songTableBody.addEventListener('click', (e) => {
        const tr = (e.target as HTMLElement | null)?.closest('tr');
        if (!tr || !songTableBody.contains(tr)) return;
        const id = Number(tr.dataset.id);
        const index = Number(tr.dataset.index);
        if (Number.isFinite(id) && Number.isFinite(index)) this.handleRowClick(id, index, e);
      });
      songTableBody.addEventListener('dblclick', async (e) => {
        const tr = (e.target as HTMLElement | null)?.closest('tr');
        if (!tr || !songTableBody.contains(tr)) return;
        const index = Number(tr.dataset.index);
        const song = this.filteredCatalog[index];
        if (!song) return;
        // Double click selects and loads; starting remains an explicit action.
        this.playlist = [song];
        this.currentPlaylistIndex = 0;
        this.syncPlaylistToRenderer();
        this.prefetchSongs(this.playlistWindow());
        this.closeModal();
        await this.loadSongFromCatalog(song);
      });
    }

    const playlistTableBody = document.getElementById('playlist-table-body');
    if (playlistTableBody) {
      playlistTableBody.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        const tr = target?.closest('tr');
        if (!tr || !playlistTableBody.contains(tr)) return;
        const idx = Number(tr.dataset.idx);
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.playlist.length) return;

        if (target?.classList.contains('playlist-row-cb')) {
          e.stopPropagation();
          const cb = target as HTMLInputElement;
          if (cb.checked) this.selectedPlaylistIndices.add(idx);
          else this.selectedPlaylistIndices.delete(idx);
          this.lastSelectedPlaylistIndex = idx;
          this.updatePlaylistRowSelectionStyles();
          this.updateStatus();
          return;
        }
        const btn = target?.closest('button');
        if (btn) {
          e.stopPropagation();
          if (btn.classList.contains('btn-seq-up') && idx > 0) {
            const temp = this.playlist[idx];
            this.playlist[idx] = this.playlist[idx - 1];
            this.playlist[idx - 1] = temp;
            if (this.currentPlaylistIndex === idx) this.currentPlaylistIndex = idx - 1;
            else if (this.currentPlaylistIndex === idx - 1) this.currentPlaylistIndex = idx;
            this.renderPlaylistTable();
            this.syncPlaylistToRenderer();
          } else if (btn.classList.contains('btn-seq-down') && idx < this.playlist.length - 1) {
            const temp = this.playlist[idx];
            this.playlist[idx] = this.playlist[idx + 1];
            this.playlist[idx + 1] = temp;
            if (this.currentPlaylistIndex === idx) this.currentPlaylistIndex = idx + 1;
            else if (this.currentPlaylistIndex === idx + 1) this.currentPlaylistIndex = idx;
            this.renderPlaylistTable();
            this.syncPlaylistToRenderer();
          } else if (btn.classList.contains('btn-seq-del')) {
            if (idx === this.currentPlaylistIndex && this.round.state === 'playing') {
              this.updateStatus('正在演奏的曲目不能移除');
              return;
            }
            const removedCurrent = idx === this.currentPlaylistIndex;
            this.playlist.splice(idx, 1);
            this.selectedPlaylistIndices.delete(idx);
            if (idx < this.currentPlaylistIndex) {
              this.currentPlaylistIndex--;
            } else if (this.currentPlaylistIndex >= this.playlist.length) {
              this.currentPlaylistIndex = Math.max(0, this.playlist.length - 1);
            }
            this.renderPlaylistTable();
            this.syncPlaylistToRenderer();
            if (removedCurrent) {
              if (this.playlist.length > 0) void this.loadCurrentPlaylistItem(false);
              else this.prepareForSongChange();
            }
          }
          return;
        }
        if (window.matchMedia('(orientation: portrait) and (pointer: coarse)').matches
          && !e.ctrlKey && !e.metaKey && !e.shiftKey && this.round.state !== 'playing') {
          this.closeModal();
          void this.selectPlaylistItem(idx);
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          if (this.selectedPlaylistIndices.has(idx)) this.selectedPlaylistIndices.delete(idx);
          else this.selectedPlaylistIndices.add(idx);
          this.lastSelectedPlaylistIndex = idx;
        } else if (e.shiftKey && this.lastSelectedPlaylistIndex >= 0) {
          const start = Math.min(this.lastSelectedPlaylistIndex, idx);
          const end = Math.max(this.lastSelectedPlaylistIndex, idx);
          this.selectedPlaylistIndices.clear();
          for (let i = start; i <= end; i++) this.selectedPlaylistIndices.add(i);
        } else {
          this.selectedPlaylistIndices.clear();
          this.selectedPlaylistIndices.add(idx);
          this.lastSelectedPlaylistIndex = idx;
        }
        this.updatePlaylistRowSelectionStyles();
        this.updateStatus();
      });
      playlistTableBody.addEventListener('dblclick', async (e) => {
        const tr = (e.target as HTMLElement | null)?.closest('tr');
        if (!tr || !playlistTableBody.contains(tr)) return;
        const idx = Number(tr.dataset.idx);
        const song = this.playlist[idx];
        if (!song) return;
        this.currentPlaylistIndex = idx;
        this.syncPlaylistToRenderer();
        this.closeModal();
        await this.loadSongFromCatalog(song);
      });
    }

    // Action Buttons
    document.getElementById('btn-add-selected')?.addEventListener('click', () => {
      this.addSelectedToPlaylist();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-del-selected')?.addEventListener('click', () => {
      this.deleteSelectedSongs();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-clear-playlist')?.addEventListener('click', () => {
      this.clearPlaylist();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-add-favorite')?.addEventListener('click', () => {
      this.addFavorites();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-remove-favorite')?.addEventListener('click', () => {
      this.removeFavorites();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-reload-list')?.addEventListener('click', () => {
      this.reloadCatalog();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-modal-export-chart')?.addEventListener('click', () => {
      this.exportSelectedChart();
      this.audio.playSfx('click');
    });

    document.getElementById('btn-confirm-selection')?.addEventListener('click', () => {
      this.confirmSelection();
      this.audio.playSfx('click');
    });

    // Check all checkbox in playlist view
    const playlistCheckAll = document.getElementById('playlist-check-all') as HTMLInputElement | null;
    if (playlistCheckAll) {
      playlistCheckAll.addEventListener('change', () => {
        if (playlistCheckAll.checked) {
          this.playlist.forEach((_, idx) => this.selectedPlaylistIndices.add(idx));
        } else {
          this.selectedPlaylistIndices.clear();
        }
        this.updatePlaylistRowSelectionStyles();
        this.updateStatus();
      });
    }

    // Close Modal Button
    document.getElementById('btn-close-modal')?.addEventListener('click', () => {
      this.closeModal();
      this.audio.playSfx('click');
    });

    // Global Modal Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      const modal = document.getElementById('song-modal');
      if (!modal || !modal.classList.contains('active')) return;

      if (e.key === 'Escape') {
        this.closeModal();
        return;
      }

      if (e.key === 'Delete') {
        if (e.target instanceof HTMLElement && (e.target.matches('input, textarea, select') || e.target.isContentEditable)) return;
        e.preventDefault();
        this.deleteSelectedSongs();
        return;
      }

      if (e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 's') {
          e.preventDefault();
          this.addSelectedToPlaylist();
        } else if (key === 'd') {
          e.preventDefault();
          this.deleteSelectedSongs();
        } else if (key === 'c') {
          e.preventDefault();
          this.clearPlaylist();
        } else if (key === 'f') {
          e.preventDefault();
          if (this.currentTab === 'favorites') this.removeFavorites();
          else this.addFavorites();
        } else if (key === 'l') {
          e.preventDefault();
          this.reloadCatalog();
        } else if (key === 'o') {
          e.preventDefault();
          this.confirmSelection();
        }
      }
    });
  }

  private switchTab(tab: SongTab): void {
    const wasPopular = this.currentTab === 'popular-mine' || this.currentTab === 'popular-global';
    const isPopular = tab === 'popular-mine' || tab === 'popular-global';
    if (isPopular && !wasPopular) {
      this.previousSort = { column: this.sortColumn, ascending: this.sortAscending };
    } else if (!isPopular && wasPopular && this.previousSort) {
      this.sortColumn = this.previousSort.column;
      this.sortAscending = this.previousSort.ascending;
      this.previousSort = null;
    }
    if (isPopular) {
      this.sortColumn = 'popularity';
      this.sortAscending = false;
    } else {
      this.popularRequestId++;
    }
    this.currentTab = tab;
    document.getElementById('btn-add-favorite')?.classList.toggle('hidden', tab === 'favorites');
    document.getElementById('btn-remove-favorite')?.classList.toggle('hidden', tab !== 'favorites');
    document.querySelectorAll('.win-tab-btn').forEach(btn => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.tab === tab);
    });

    const catalogViewport = document.getElementById('catalog-viewport');
    const playlistViewport = document.getElementById('playlist-viewport');
    const filtersRow = document.getElementById('win-filters-row');
    const popularityHeading = document.getElementById('popularity-heading');
    const songTable = document.getElementById('song-data-table');
    songTable?.classList.toggle('show-leader', tab === 'popular-mine');
    songTable?.classList.toggle('hide-popularity', tab === 'popular-global');
    if (popularityHeading) popularityHeading.textContent = tab === 'popular-mine'
      ? '我的次数' : tab === 'popular-global' ? '全服次数' : '人气';
    this.updateSortIndicators();

    if (tab === 'playlist') {
      catalogViewport?.classList.add('hidden');
      playlistViewport?.classList.remove('hidden');
      filtersRow?.classList.add('hidden');
      this.renderPlaylistTable();
    } else {
      catalogViewport?.classList.remove('hidden');
      playlistViewport?.classList.add('hidden');
      filtersRow?.classList.toggle('hidden', tab !== 'catalog');
      this.applyFilters();
      if (isPopular) void this.loadPopularSongs();
    }
  }

  private async loadPopularSongs(force = false): Promise<void> {
    const tab = this.currentTab;
    if (tab !== 'popular-mine' && tab !== 'popular-global') return;
    const requestId = ++this.popularRequestId;
    if (tab === 'popular-mine' && this.currentUserId === null) {
      this.popularCounts = new Map();
      this.popularLeaders = new Map();
      this.popularMessage = '登录后可查看我的热门曲目';
      this.applyFilters();
      return;
    }
    if (force) {
      this.popularCache.delete(tab);
      this.popularPending.delete(tab);
    }
    const cached = this.popularCache.get(tab);
    if (cached) {
      this.popularCounts = cached.counts;
      this.popularLeaders = cached.leaders;
      this.popularMessage = cached.counts.size === 0 ? '暂无已记录的热门曲目' : '未找到匹配曲目';
      this.applyFilters();
      return;
    }
    this.popularCounts = new Map();
    this.popularLeaders = new Map();
    this.popularMessage = '热门曲目加载中…';
    this.applyFilters();
    try {
      const stats = await this.fetchPopularSongs(tab);
      if (requestId !== this.popularRequestId) return;
      this.popularCounts = stats.counts;
      this.popularLeaders = stats.leaders;
      this.popularMessage = this.popularCounts.size === 0
        ? '暂无已记录的热门曲目' : '未找到匹配曲目';
    } catch {
      if (requestId !== this.popularRequestId) return;
      this.popularMessage = '热门统计暂不可用，请稍后重试';
    }
    this.applyFilters();
  }

  private async fetchPopularSongs(
    tab: PopularTab, force = false
  ): Promise<PopularStats> {
    if (force) {
      this.popularCache.delete(tab);
      this.popularPending.delete(tab);
    }
    const cached = this.popularCache.get(tab);
    if (cached) return cached;
    let pending = this.popularPending.get(tab);
    if (!pending) {
      const url = tab === 'popular-mine' ? '/api/songs/popular/me' : '/api/songs/popular';
      pending = (async () => {
        const response = await fetch(url, {
          credentials: 'same-origin', signal: AbortSignal.timeout(8_000)
        });
        if (!response.ok) throw new Error(`请求失败 (${response.status})`);
        return response.json() as Promise<Array<{ songId: number; playCount: number; topPlayerName: string | null }>>;
      })();
      this.popularPending.set(tab, pending);
    }
    try {
      const items = await pending;
      const stats = {
        counts: new Map(items.map(item => [item.songId, item.playCount])),
        leaders: new Map(items.filter(item => item.topPlayerName).map(item => [item.songId, item.topPlayerName!]))
      };
      if (this.popularPending.get(tab) === pending) this.popularCache.set(tab, stats);
      return stats;
    } finally {
      if (this.popularPending.get(tab) === pending) this.popularPending.delete(tab);
    }
  }

  private async warmPopularSongs(tab: 'popular-mine' | 'popular-global', force = false): Promise<void> {
    if (tab === 'popular-mine' && this.currentUserId === null) return;
    try {
      await this.fetchPopularSongs(tab, force);
      if (this.currentTab === tab && document.getElementById('song-modal')?.classList.contains('active')) {
        void this.loadPopularSongs();
      }
    } catch (error) {
      console.warn('Could not load popular songs:', error);
    }
  }

  private async refreshPopularStats(): Promise<void> {
    const updates = [this.warmPopularSongs('popular-global', true)];
    if (this.currentUserId !== null) updates.push(this.warmPopularSongs('popular-mine', true));
    await Promise.all(updates);
  }

  private applyFilters(): void {
    let list = this.catalog;

    // Tab filter (favorites)
    if (this.currentTab === 'favorites') {
      list = list.filter(s => this.favorites.has(s.id));
    } else if (this.currentTab === 'popular-mine' || this.currentTab === 'popular-global') {
      list = list.filter(s => this.popularCounts.has(s.id));
    }

    // The filters belong to the full catalog only.
    if (this.currentTab === 'catalog' && this.activeDifficultyFilters.size > 0) {
      list = list.filter(s => this.activeDifficultyFilters.has(s.level));
    }

    if (this.currentTab === 'catalog' && this.searchKeyword) {
      const q = this.searchKeyword;
      list = list.filter(s =>
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        s.charter.toLowerCase().includes(q) ||
        String(s.id).includes(q)
      );
    }

    // Sort
    const col = this.sortColumn;
    const asc = this.sortAscending;
    list = [...list].sort((a, b) => {
      let valA: any = a.id;
      let valB: any = b.id;
      if (col === 'title') {
        valA = a.title.toLowerCase();
        valB = b.title.toLowerCase();
      } else if (col === 'level') {
        valA = a.level;
        valB = b.level;
      } else if (col === 'popularity') {
        const popular = this.currentTab === 'popular-mine' || this.currentTab === 'popular-global';
        valA = popular ? this.popularCounts.get(a.id) || 0 : a.popularity || 0;
        valB = popular ? this.popularCounts.get(b.id) || 0 : b.popularity || 0;
      } else if (col === 'duration') {
        valA = a.durationSec;
        valB = b.durationSec;
      }
      if (valA < valB) return asc ? -1 : 1;
      if (valA > valB) return asc ? 1 : -1;
      return a.id - b.id;
    });

    this.filteredCatalog = list;
    this.visibleRowCount = 100;
    this.renderCatalogTable(true);
    this.updateStatus();
  }

  private updateSortIndicators(): void {
    const ids = ['id', 'title', 'level', 'popularity', 'duration'];
    for (const id of ids) {
      const el = document.getElementById(`sort-ind-${id}`);
      if (el) {
        if (this.sortColumn === id) {
          el.textContent = this.sortAscending ? '▲' : '▼';
        } else {
          el.textContent = '';
        }
      }
    }
  }

  private renderCatalogTable(resetScroll = false): void {
    const tbody = document.getElementById('song-table-body');
    const emptyMsg = document.getElementById('table-empty-msg');
    if (!tbody) return;

    if (resetScroll) {
      const viewport = document.getElementById('catalog-viewport');
      if (viewport) viewport.scrollTop = 0;
      tbody.innerHTML = '';
    }

    const currentCount = tbody.children.length;
    const targetCount = Math.min(this.filteredCatalog.length, this.visibleRowCount);

    if (this.filteredCatalog.length === 0) {
      emptyMsg?.classList.remove('hidden');
      if (emptyMsg) emptyMsg.textContent = this.currentTab === 'popular-mine' || this.currentTab === 'popular-global'
        ? this.popularMessage : '未找到匹配曲目';
    } else {
      emptyMsg?.classList.add('hidden');
    }

    const fragment = document.createDocumentFragment();
    for (let i = currentCount; i < targetCount; i++) {
      const song = this.filteredCatalog[i];
      const tr = document.createElement('tr');
      tr.dataset.id = String(song.id);
      tr.dataset.index = String(i);
      if (this.selectedCatalogIds.has(song.id)) {
        tr.classList.add('selected');
      }

      const displayTitle = song.charter ? `${song.title} / ${song.charter}` : song.title;
      tr.innerHTML = `
        <td class="col-id">${song.id}</td>
        <td class="col-title" title="${escapeHtml(displayTitle)}">${escapeHtml(displayTitle)}</td>
        <td class="col-level">${song.level}</td>
        <td class="col-pop">${this.currentTab === 'popular-mine' || this.currentTab === 'popular-global'
          ? (this.popularCounts.get(song.id) ?? 0).toLocaleString()
          : song.popularity ? song.popularity.toLocaleString() : '-'}</td>
        <td class="col-leader" title="${escapeHtml(this.popularLeaders.get(song.id) ?? '暂无上榜成绩')}">${escapeHtml(this.popularLeaders.get(song.id) ?? '—')}</td>
        <td class="col-len">${formatDuration(song.durationSec)}</td>
      `;

      fragment.appendChild(tr);
    }
    tbody.appendChild(fragment);
  }

  private handleRowClick(songId: number, rowIndex: number, e: MouseEvent): void {
    if (e.ctrlKey || e.metaKey) {
      if (this.selectedCatalogIds.has(songId)) {
        this.selectedCatalogIds.delete(songId);
      } else {
        this.selectedCatalogIds.add(songId);
      }
      this.lastSelectedRowIndex = rowIndex;
    } else if (e.shiftKey && this.lastSelectedRowIndex >= 0) {
      const start = Math.min(this.lastSelectedRowIndex, rowIndex);
      const end = Math.max(this.lastSelectedRowIndex, rowIndex);
      this.selectedCatalogIds.clear();
      for (let i = start; i <= end; i++) {
        if (this.filteredCatalog[i]) {
          this.selectedCatalogIds.add(this.filteredCatalog[i].id);
        }
      }
    } else {
      this.selectedCatalogIds.clear();
      this.selectedCatalogIds.add(songId);
      this.lastSelectedRowIndex = rowIndex;
    }
    this.updateRowSelectionStyles();
    this.updateStatus();
    if (this.selectionPrefetchTimer) clearTimeout(this.selectionPrefetchTimer);
    this.selectionPrefetchTimer = setTimeout(() => {
      this.selectionPrefetchTimer = null;
      const selected: SongCatalogItem[] = [];
      for (const song of this.filteredCatalog) {
        if (this.selectedCatalogIds.has(song.id)) {
          selected.push(song);
          if (selected.length >= PREFETCH_VOS_LIMIT) break;
        }
      }
      this.prefetchSongs([...selected, ...this.playlistWindow()]);
    }, 120);
  }

  private updateRowSelectionStyles(): void {
    const tbody = document.getElementById('song-table-body');
    if (!tbody) return;
    for (let i = 0; i < tbody.children.length; i++) {
      const row = tbody.children[i] as HTMLElement;
      const id = parseInt(row.dataset.id || '0', 10);
      row.classList.toggle('selected', this.selectedCatalogIds.has(id));
    }
  }

  private updatePlaylistRowSelectionStyles(): void {
    const tbody = document.getElementById('playlist-table-body');
    if (!tbody) return;
    for (let i = 0; i < tbody.children.length; i++) {
      const row = tbody.children[i] as HTMLElement;
      const idx = parseInt(row.dataset.idx || '-1', 10);
      const isSelected = this.selectedPlaylistIndices.has(idx);
      const isCurrent = idx === this.currentPlaylistIndex;
      row.classList.toggle('selected', isSelected || isCurrent);
      const cb = row.querySelector('.playlist-row-cb') as HTMLInputElement | null;
      if (cb) cb.checked = isSelected;
    }
    const checkAll = document.getElementById('playlist-check-all') as HTMLInputElement | null;
    if (checkAll) {
      const total = this.playlist.length;
      const selected = this.selectedPlaylistIndices.size;
      checkAll.checked = total > 0 && selected === total;
      checkAll.indeterminate = selected > 0 && selected < total;
    }
  }

  private renderPlaylistTable(): void {
    const tbody = document.getElementById('playlist-table-body');
    const emptyMsg = document.getElementById('playlist-empty-msg');
    const checkAll = document.getElementById('playlist-check-all') as HTMLInputElement | null;
    if (!tbody) return;
    tbody.innerHTML = '';

    if (this.playlist.length === 0) {
      emptyMsg?.classList.remove('hidden');
      if (checkAll) {
        checkAll.checked = false;
        checkAll.indeterminate = false;
      }
      return;
    }
    emptyMsg?.classList.add('hidden');

    const fragment = document.createDocumentFragment();
    this.playlist.forEach((song, idx) => {
      const tr = document.createElement('tr');
      tr.dataset.idx = String(idx);
      const isCurrent = idx === this.currentPlaylistIndex;
      const isSelected = this.selectedPlaylistIndices.has(idx);
      if (isCurrent || isSelected) tr.classList.add('selected');

      const displayTitle = song.charter ? `${song.title} / ${song.charter}` : song.title;
      tr.innerHTML = `
        <td class="col-check"><input type="checkbox" class="playlist-row-cb" data-idx="${idx}" ${isSelected ? 'checked' : ''}></td>
        <td class="col-seq">${idx + 1}</td>
        <td class="col-id">${song.id}</td>
        <td class="col-title" title="${escapeHtml(displayTitle)}">${isCurrent ? '▶ ' : ''}${escapeHtml(displayTitle)}</td>
        <td class="col-level">${song.level}</td>
        <td class="col-len">${formatDuration(song.durationSec)}</td>
        <td class="col-ops">
          <button class="win-btn btn-seq-up" title="上移" data-idx="${idx}">▲</button>
          <button class="win-btn btn-seq-down" title="下移" data-idx="${idx}">▼</button>
          <button class="win-btn btn-seq-del" title="移除" data-idx="${idx}">✕</button>
        </td>
      `;
      fragment.appendChild(tr);
    });
    tbody.appendChild(fragment);

    this.updatePlaylistRowSelectionStyles();
  }

  private deleteSelectedSongs(): void {
    if (this.currentTab === 'playlist') {
      if (this.selectedPlaylistIndices.size === 0) {
        this.updateStatus('请先在歌单中勾选要删除的曲目');
        return;
      }

      if (this.round.state === 'playing' && this.selectedPlaylistIndices.has(this.currentPlaylistIndex)) {
        this.updateStatus('正在演奏的曲目不能移除');
        return;
      }

      const deletedCount = this.selectedPlaylistIndices.size;
      const removedCurrent = this.selectedPlaylistIndices.has(this.currentPlaylistIndex);

      this.playlist = this.playlist.filter((_, idx) => !this.selectedPlaylistIndices.has(idx));

      if (removedCurrent) {
        this.currentPlaylistIndex = Math.max(0, Math.min(this.playlist.length - 1, this.currentPlaylistIndex));
      } else {
        let countBefore = 0;
        for (const idx of this.selectedPlaylistIndices) {
          if (idx < this.currentPlaylistIndex) countBefore++;
        }
        this.currentPlaylistIndex = Math.max(0, this.currentPlaylistIndex - countBefore);
      }

      this.selectedPlaylistIndices.clear();
      this.lastSelectedPlaylistIndex = -1;

      this.renderPlaylistTable();
      this.syncPlaylistToRenderer();

      if (removedCurrent) {
        if (this.playlist.length > 0) void this.loadCurrentPlaylistItem(false);
        else this.prepareForSongChange();
      }

      this.updateStatus(`已从歌单删除 ${deletedCount} 首曲目`);
    } else {
      if (this.selectedCatalogIds.size === 0) {
        this.updateStatus('请先在列表中选择曲目');
        return;
      }

      const initialLen = this.playlist.length;
      const removedCurrent = this.playlist.some((p, idx) => idx === this.currentPlaylistIndex && this.selectedCatalogIds.has(p.id));

      if (this.round.state === 'playing' && removedCurrent) {
        this.updateStatus('正在演奏的曲目不能移除');
        return;
      }

      this.playlist = this.playlist.filter(p => !this.selectedCatalogIds.has(p.id));
      const deletedCount = initialLen - this.playlist.length;

      if (deletedCount > 0) {
        this.currentPlaylistIndex = Math.max(0, Math.min(this.playlist.length - 1, this.currentPlaylistIndex));
        this.renderPlaylistTable();
        this.syncPlaylistToRenderer();
        if (removedCurrent) {
          if (this.playlist.length > 0) void this.loadCurrentPlaylistItem(false);
          else this.prepareForSongChange();
        }
        this.updateStatus(`已从歌单删除 ${deletedCount} 首曲目`);
      } else {
        this.updateStatus('选中的曲目不在歌单中');
      }
    }
  }

  private clearPlaylist(): void {
    if (this.playlist.length === 0) {
      this.updateStatus('歌单已经是空的了');
      return;
    }
    const count = this.playlist.length;
    this.playlist = [];
    this.currentPlaylistIndex = 0;
    this.selectedPlaylistIndices.clear();
    this.lastSelectedPlaylistIndex = -1;
    this.prepareForSongChange();
    this.renderPlaylistTable();
    this.syncPlaylistToRenderer();
    this.updateStatus(`已清空歌单（共 ${count} 首）`);
  }

  private async exportSelectedChart(): Promise<void> {
    let targetSongItem: SongCatalogItem | null = null;
    if (this.currentTab === 'playlist') {
      if (this.selectedPlaylistIndices.size > 0) {
        const firstIdx = Array.from(this.selectedPlaylistIndices)[0];
        targetSongItem = this.playlist[firstIdx];
      } else if (this.playlist.length > 0) {
        targetSongItem = this.playlist[this.currentPlaylistIndex] || this.playlist[0];
      }
    } else {
      if (this.selectedCatalogIds.size > 0) {
        const firstId = Array.from(this.selectedCatalogIds)[0];
        targetSongItem = this.catalog.find(s => s.id === firstId) || null;
      }
    }

    if (!targetSongItem && this.currentSong) {
      await this.exportCurrentChart();
      return;
    }

    if (!targetSongItem) {
      this.updateStatus('请先选择要导出谱面的曲目');
      return;
    }

    this.updateStatus(`正在准备导出: ${targetSongItem.title}...`);

    await downloadChart({
      filename: targetSongItem.filename,
      title: targetSongItem.title,
      loadSong: async () => {
        if (this.currentSong && this.playlist[this.currentPlaylistIndex]?.filename === targetSongItem.filename) {
          return this.currentSong;
        }

        try {
          return parseVos(await this.songDownloads.load(targetSongItem.filename));
        } catch {
          return undefined;
        }
      },
      onProgress: (msg) => this.updateStatus(msg)
    });
  }

  public async exportCurrentChart(): Promise<void> {
    if (!this.currentSong) {
      alert('请先载入或选择一首曲目');
      return;
    }
    const currentItem = this.playlist[this.currentPlaylistIndex];
    const filename = currentItem?.filename || `${this.currentSong.title}.vos`;

    await downloadChart({
      filename,
      song: this.currentSong,
      title: this.currentSong.title,
      onProgress: (msg) => this.updateStatus(msg)
    });
  }

  private addSelectedToPlaylist(): void {
    if (this.selectedCatalogIds.size === 0) return;
    const selected = this.catalog.filter(s => this.selectedCatalogIds.has(s.id));
    for (const s of selected) {
      if (!this.playlist.some(p => p.id === s.id && p.filename === s.filename)) {
        this.playlist.push(s);
      }
    }
    this.syncPlaylistToRenderer();
    this.prefetchSongs(this.playlistWindow());
    this.updateStatus(`已添加 ${selected.length} 首曲目到歌单`);
  }

  private addFavorites(): void {
    if (this.selectedCatalogIds.size === 0) return;
    let added = 0;
    for (const id of this.selectedCatalogIds) {
      if (!this.favorites.has(id)) {
        this.favorites.add(id);
        added++;
      }
    }
    this.persistFavorites();
    this.updateStatus(`已添加 ${added} 首曲目到收藏夹`);
  }

  private removeFavorites(): void {
    if (this.currentTab !== 'favorites' || this.selectedCatalogIds.size === 0) {
      this.updateStatus('请先在收藏夹中选择曲目');
      return;
    }
    let removed = 0;
    for (const id of this.selectedCatalogIds) {
      if (this.favorites.delete(id)) removed++;
    }
    this.selectedCatalogIds.clear();
    this.persistFavorites();
    this.applyFilters();
    this.updateStatus(`已从收藏夹删除 ${removed} 首曲目`);
  }

  private persistFavorites(): void {
    try {
      localStorage.setItem('meowcan.favorites', JSON.stringify(Array.from(this.favorites)));
    } catch {
      // ignore
    }
  }

  private reloadCatalog(): void {
    // Reset all filters
    this.searchKeyword = '';
    this.activeDifficultyFilters.clear();
    this.selectedCatalogIds.clear();
    this.sortColumn = this.currentTab === 'popular-mine' || this.currentTab === 'popular-global'
      ? 'popularity' : 'level';
    this.sortAscending = this.sortColumn !== 'popularity';

    const searchInput = document.getElementById('modal-search-input') as HTMLInputElement | null;
    if (searchInput) searchInput.value = '';
    const diffCbs = document.querySelectorAll('.diff-cb') as NodeListOf<HTMLInputElement>;
    diffCbs.forEach(cb => cb.checked = false);

    this.updateSortIndicators();
    this.applyFilters();
    if (this.currentTab === 'popular-mine' || this.currentTab === 'popular-global') {
      this.popularCache.delete(this.currentTab);
      this.popularPending.delete(this.currentTab);
      void this.loadPopularSongs();
    } else if (this.currentTab === 'catalog') {
      void this.refreshCatalog();
    }
  }

  private async refreshCatalog(): Promise<void> {
    this.updateStatus('正在更新在线曲库…');
    try {
      const songs = await this.fetchAndCacheCatalog();
      const byFilename = new Map(songs.map(song => [song.filename, song]));
      const currentFilename = this.playlist[this.currentPlaylistIndex]?.filename;
      this.catalog = songs;
      this.catalogOnline = true;
      this.playlist = this.playlist
        .map(song => byFilename.get(song.filename))
        .filter((song): song is SongCatalogItem => Boolean(song));
      this.currentPlaylistIndex = Math.max(0,
        this.playlist.findIndex(song => song.filename === currentFilename));
      this.selectedPlaylistIndices.clear();
      this.syncPlaylistToRenderer();
      this.applyFilters();
      this.updateStatus(`在线曲库已更新，共 ${songs.length} 首`);
    } catch (error) {
      console.warn('Could not refresh song catalog:', error);
      this.updateStatus('在线曲库暂不可用，继续使用当前曲库');
    }
  }

  private async confirmSelection(): Promise<void> {
    if (this.playlist.length === 0) {
      if (this.selectedCatalogIds.size > 0) {
        this.addSelectedToPlaylist();
      } else if (this.filteredCatalog.length > 0) {
        this.playlist.push(this.filteredCatalog[0]);
      }
    }
    if (this.playlist.length > 0) {
      this.currentPlaylistIndex = Math.max(0, Math.min(this.playlist.length - 1, this.currentPlaylistIndex));
      this.syncPlaylistToRenderer();
      this.prefetchSongs(this.playlistWindow());
    }
    this.closeModal();
    if (this.playlist.length > 0) {
      const current = this.playlist[this.currentPlaylistIndex];
      await this.loadSongFromCatalog(current);
    }
  }

  private closeModal(): void {
    document.getElementById('song-modal')?.classList.remove('active');
    this.popularRequestId++;
    if (this.selectionPrefetchTimer) {
      clearTimeout(this.selectionPrefetchTimer);
      this.selectionPrefetchTimer = null;
    }
    if (this.playlist.length > 0) this.prefetchPlaylistLeaderboards();
  }

  private playlistWindow(limit = PREFETCH_VOS_LIMIT): SongCatalogItem[] {
    if (this.playlist.length <= limit) return this.playlist;
    const start = Math.max(0, Math.min(this.currentPlaylistIndex, this.playlist.length - limit));
    return this.playlist.slice(start, start + limit);
  }

  private prefetchPlaylistLeaderboards(): void {
    const window = this.playlistWindow(PREFETCH_LEADERBOARD_LIMIT);
    if (window.length > 0) void this.leaderboard.prefetch(window.map(song => song.id));
  }

  private prefetchSongs(songs: readonly SongCatalogItem[]): void {
    if (this.selectionPrefetchTimer) {
      clearTimeout(this.selectionPrefetchTimer);
      this.selectionPrefetchTimer = null;
    }
    const filenames = [...new Set(songs.map(song => song.filename))].slice(0, PREFETCH_VOS_LIMIT);
    if (filenames.length > 0) void this.songDownloads.prefetch(filenames);
  }

  private updateStatus(customMsg?: string): void {
    const statusText = document.getElementById('win-status-text');
    const selText = document.getElementById('win-selection-text');
    const favBadge = document.getElementById('fav-badge');
    const playlistBadge = document.getElementById('playlist-badge');

    if (statusText) {
      if (customMsg) {
        statusText.textContent = customMsg;
      } else {
        statusText.textContent = `当前列表: ${this.filteredCatalog.length} 首 / 全库 ${this.catalog.length} 首`;
      }
    }

    if (selText) {
      if (this.currentTab === 'playlist') {
        selText.textContent = `已选: ${this.selectedPlaylistIndices.size} / ${this.playlist.length} 首`;
      } else {
        selText.textContent = `已选: ${this.selectedCatalogIds.size} 首`;
      }
    }

    if (favBadge) {
      favBadge.textContent = this.favorites.size > 0 ? `(${this.favorites.size})` : '';
    }

    if (playlistBadge) {
      playlistBadge.textContent = this.playlist.length > 0 ? `(${this.playlist.length})` : '';
    }
  }

  public syncPlaylistToRenderer(): void {
    const displayItems: PlaylistItemDisplay[] = this.playlist.map(item => ({
      id: item.id,
      title: item.title,
      level: item.level,
      artist: item.artist,
      charter: item.charter
    }));
    this.renderer.setPlaylist(displayItems, this.currentPlaylistIndex);
    this.persistPlaylist();
    this.updateStatus();
    this.syncArcadeControls();
  }

  private syncPortraitPlaylist(): void {
    const item = this.playlist[this.currentPlaylistIndex];
    const title = document.getElementById('portrait-playlist-title');
    const count = document.getElementById('portrait-playlist-count');
    if (title) title.textContent = item?.title ?? '尚未选择歌曲';
    if (count) count.textContent = item
      ? `第 ${this.currentPlaylistIndex + 1} / ${this.playlist.length} 首 · 查看歌单`
      : '打开歌单';
    const playing = this.round.state === 'playing';
    const prev = document.getElementById('btn-portrait-prev') as HTMLButtonElement | null;
    const next = document.getElementById('btn-portrait-next') as HTMLButtonElement | null;
    if (prev) prev.disabled = playing || this.currentPlaylistIndex <= 0;
    if (next) next.disabled = playing || this.currentPlaylistIndex >= this.playlist.length - 1;
  }

  private setupPortraitModalPlacement(): void {
    const modal = document.getElementById('song-modal');
    const wrapper = document.getElementById('game-wrapper');
    if (!modal || !wrapper) return;
    const portrait = window.matchMedia('(orientation: portrait)');
    const placeModal = () => {
      if (portrait.matches) document.body.appendChild(modal);
      else wrapper.appendChild(modal);
    };
    portrait.addEventListener('change', placeModal);
    placeModal();
  }

  private restorePlaylist(): void {
    try {
      const raw = localStorage.getItem('meowcan.playlist.v1');
      const saved = raw ? JSON.parse(raw) as { index?: number; songs?: { filename?: string }[] } : null;
      if (!saved || !Array.isArray(saved.songs)) return;
      const byFilename = new Map(this.catalog.map(song => [song.filename, song]));
      this.playlist = saved.songs
        .map(entry => typeof entry?.filename === 'string' ? byFilename.get(entry.filename) : undefined)
        .filter((song): song is SongCatalogItem => Boolean(song));
      const index = Number.isInteger(saved.index) ? saved.index! : 0;
      this.currentPlaylistIndex = this.playlist.length > 0
        ? Math.max(0, Math.min(this.playlist.length - 1, index)) : 0;
    } catch {
      this.playlist = [];
      this.currentPlaylistIndex = 0;
    }
  }

  private persistPlaylist(): void {
    if (!this.catalogOnline) return;
    try {
      localStorage.setItem('meowcan.playlist.v1', JSON.stringify({
        index: this.currentPlaylistIndex,
        songs: this.playlist.map(song => ({ filename: song.filename }))
      }));
    } catch {
      // Storage is optional.
    }
  }

  public async loadCurrentPlaylistItem(autoPlay = false): Promise<boolean> {
    if (this.playlist.length === 0) return false;
    const item = this.playlist[this.currentPlaylistIndex];
    const loaded = await this.loadSongFromCatalog(item);
    if (loaded && autoPlay && this.isAudioUnlocked) {
      this.playSong();
    }
    return loaded;
  }

  public async loadSongFromCatalog(item: SongCatalogItem): Promise<boolean> {
    const requestId = ++this.loadRequestId;
    this.prepareForSongChange();
    this.setNowPlayingTitle(`加载中: ${item.title}...`);

    try {
      const arr = await this.songDownloads.load(item.filename);
      if (requestId !== this.loadRequestId) return false;
      return this.loadSongData(arr, item.filename, item.id, item);
    } catch (e) {
      console.error('Error loading song:', e);
      if (requestId === this.loadRequestId) this.setNowPlayingTitle(`加载失败: ${item.title}`);
      return false;
    }
  }

  private shouldStartOnLoad = false;

  private setNowPlayingTitle(title: string): void {
    const titleEl = document.getElementById('now-playing-title');
    if (titleEl) titleEl.textContent = title;
  }

  private renderNowPlaying(
    song: VosSongData | null,
    songId: number | null,
    catalogSong?: SongCatalogItem
  ): void {
    const metadata = resolveNowPlayingMetadata(song, catalogSong);
    this.setNowPlayingTitle(metadata?.title || '尚未选择曲目');
    const idEl = document.getElementById('now-playing-id');
    const levelEl = document.getElementById('now-playing-level');
    const durationEl = document.getElementById('now-playing-duration');
    const artistEl = document.getElementById('now-playing-artist');
    if (idEl) idEl.textContent = songId === null ? (metadata ? '本地' : '—') : String(songId);
    if (levelEl) levelEl.textContent = metadata ? `Lv.${metadata.level}` : '—';
    if (durationEl) durationEl.textContent = metadata ? formatDuration(metadata.durationSec) : '--:--';
    if (artistEl) artistEl.textContent = metadata?.artist || '—';
  }

  public loadSongData(
    arr: ArrayBuffer,
    name = 'Song',
    songId: number | null = null,
    catalogSong?: SongCatalogItem
  ): boolean {
    try {
      const parsed = parseVos(arr);
      this.prepareForSongChange();
      this.currentSong = parsed;
      this.currentSongId = songId;
      this.currentSongFilename = name;
      this.restoreSongSpeed(name);
      this.leaderboard.setSong(songId);

      this.judgment.setNotes(this.currentSong.playableNotes, this.currentSong.tempoMap);
      this.renderer.setTempoMap(this.currentSong.tempoMap);
      this.renderer.setSongInfo(this.currentSong.title, this.currentSong.artist, this.currentSong.level);
      this.syncPlaylistToRenderer();
      this.renderer.updateCombo(0);
      this.roundEndSec = calculateRoundEndSec(this.currentSong);

      this.renderNowPlaying(this.currentSong, songId, catalogSong);

      this.syncArcadeControls();

      this.renderer.renderFrame(
        0,
        this.currentSong.playableNotes,
        this.judgment.score,
        this.currentSong.durationSec,
        this.currentSong.tempoMap
      );
      if (this.shouldStartOnLoad) {
        this.shouldStartOnLoad = false;
        this.playSong();
      }
      return true;
    } catch (e) {
      alert('解析 VOS 谱面失败: ' + (e as Error).message);
      return false;
    }
  }

  public async playSong(): Promise<void> {
    if (!this.isBootReady || this.isAudioSourceLoading
      || this.isPreparingRound || this.isSkinLoading || this.round.state === 'playing') return;
    this.leaderboard.beginRound();
    this.scoreOvertakes.setBlocked(true);
    this.isPreparingRound = true;
    this.syncArcadeControls();
    let requestId = this.loadRequestId;
    try {
      this.setRoundPreparationStatus(
        this.preferredAudioSource === 'soundfont' ? '正在准备软音源…' : '正在准备音频…'
      );
      await this.audio.init();
      if (requestId !== this.loadRequestId) return;
      this.isAudioUnlocked = true;

      if (!this.currentSong) {
        if (this.playlist.length > 0) {
          if (!await this.loadCurrentPlaylistItem(false)) return;
          requestId = this.loadRequestId;
        } else {
          this.shouldStartOnLoad = true;
          return;
        }
      }

      if (this.preferredAudioSource === 'soundfont') {
        const soundFont = this.getPreferredSoundFont();
        if (!soundFont) throw new Error('没有找到可用的音源包');
        const started = performance.now();
        if (!isLocalSoundFont(soundFont)) {
          this.setRoundPreparationStatus('正在保存音色库…');
          await storeDownloadedSoundFont(soundFont);
        }
        await this.audio.setSoundSource('soundfont', soundFont, progress => {
          if (progress.phase === 'extract') this.setRoundPreparationStatus('正在提取本曲所需音色…');
          else if (progress.phase === 'initialize') this.setRoundPreparationStatus('正在初始化采样音源…');
        }, this.currentSong);
        console.info(`SoundFont round preparation: ${(performance.now() - started).toFixed(0)} ms.`);
      } else {
        await this.audio.setSoundSource('procedural');
      }
      if (requestId !== this.loadRequestId) return;

      this.setRoundPreparationStatus('');
      this.judgment.setNotes(this.currentSong.playableNotes, this.currentSong.tempoMap);
      this.renderer.setTempoMap(this.currentSong.tempoMap);
      this.autoPlayIndex = 0;
      this.autoSoundIndex = 0;
      this.cancelInputsWithoutJudgment();
      this.renderer.resetEffects();
      this.renderer.hideResult();
      this.renderer.prewarmNoteSprites();
      // Give even tick-zero notes a full approach, on the audio master clock.
      this.roundIsPractice = this.practiceEnabled;
      this.practicePaused = false;
      this.practiceDrag = null;
      this.clearPracticeLoop();
      this.audio.setPlaybackRate(this.roundIsPractice ? this.practiceRate : 1, this.roundIsPractice);
      this.audio.startSong(this.currentSong.bgmNotes, this.currentSong.midiEvents, -3);
      this.visualClock.reset();
      this.audio.playSfx('count', 1 / this.audio.getPlaybackRate());
      this.audio.playSfx('count', 2 / this.audio.getPlaybackRate());
      this.audio.playSfx('go', 3 / this.audio.getPlaybackRate());
      this.renderer.showCountdown(-3);
      this.isRunning = true;
      this.roundUsedAutoPlay = this.isAutoPlay;
      const saveStatus = document.getElementById('score-save-status');
      if (saveStatus) saveStatus.textContent = this.roundIsPractice ? '练习成绩不计入任何排行' : this.isAutoPlay ? '自动演奏成绩不计入排行榜' : '';
      this.round.begin();
      this.saveSongSpeed();
    } catch (error) {
      console.error('Could not prepare round:', error);
      this.setRoundPreparationStatus('资源准备失败，请再次开始以重试');
    } finally {
      this.isPreparingRound = false;
      if (!this.isRunning) this.scoreOvertakes.setBlocked(false);
      this.syncArcadeControls();
    }
  }

  private setRoundPreparationStatus(message: string): void {
    const status = document.getElementById('score-save-status');
    if (status) status.textContent = message;
  }

  public restartSong(): void {
    if (!this.currentSong || this.isPreparingRound || this.isAudioSourceLoading || this.isSkinLoading) return;
    this.audio.playSfx('click');
    if (this.round.state === 'playing') {
      this.isRunning = false;
      this.round.reset();
      this.cancelInputsWithoutJudgment();
      this.audio.stopSong();
      this.renderer.resetEffects();
      this.renderer.hideResult();
      this.renderer.showCountdown(null);
      this.syncArcadeControls();
    }
    void this.playSong();
  }

  public abortSong(): void {
    if (this.round.state !== 'playing') return;
    this.finishRound(getRoundOutcome(this.judgment.score.accuracy));
    this.audio.playSfx('click');
  }

  private syncArcadeControls(): void {
    const start = document.getElementById('btn-arcade-start') as HTMLButtonElement | null;
    const abort = document.getElementById('btn-arcade-abort') as HTMLButtonElement | null;
    const playing = this.round.state === 'playing';
    const controlsLocked = !this.isBootReady || playing
      || this.isPreparingRound || this.isAudioSourceLoading || this.isSkinLoading;
    const currentItem = this.playlist[this.currentPlaylistIndex];

    if (start) {
      start.disabled = controlsLocked;
      if (currentItem) {
        start.title = `开始演奏: [Lv.${currentItem.level}] ${currentItem.title}`;
      }
    }
    if (abort) abort.disabled = !playing;
    const portraitStart = document.getElementById('btn-portrait-start') as HTMLButtonElement | null;
    const portraitAbort = document.getElementById('btn-portrait-abort') as HTMLButtonElement | null;
    if (portraitStart) {
      portraitStart.disabled = controlsLocked;
      portraitStart.title = start?.title ?? '开始演奏';
    }
    if (portraitAbort) portraitAbort.disabled = !playing;
    const settings = document.getElementById('btn-settings') as HTMLButtonElement | null;
    if (settings) settings.disabled = controlsLocked;
    document.getElementById('btn-skin')?.toggleAttribute('disabled', controlsLocked);
    document.getElementById('btn-note-skin')?.toggleAttribute(
      'disabled', controlsLocked || this.renderer.getSkin() === 'mobile'
    );
    this.syncPortraitPlaylist();
    this.syncPracticeControls();

  }

  private loadKeyBindings(): void {
    try {
      const saved = localStorage.getItem('meowcan.laneKeys.v1');
      const parsed: unknown = saved ? JSON.parse(saved) : null;
      if (isLaneKeyBindings(parsed)) this.laneKeys = parsed.map(binding => ({ ...binding }));
    } catch {
      this.laneKeys = DEFAULT_LANE_KEYS.map(binding => ({ ...binding }));
    }
    this.rebuildLaneKeyMap();
    this.renderer.setLaneKeyLabels(this.laneKeys.map(binding => binding.label));
  }

  private rebuildLaneKeyMap(): void {
    this.laneKeyMap = bindingsToLaneMap(this.laneKeys);
  }

  private applyLaneKeyBindings(bindings: readonly LaneKeyBinding[]): void {
    if (!isLaneKeyBindings(bindings)) return;
    this.cancelInputsWithoutJudgment();
    this.laneKeys = bindings.map(binding => ({ ...binding }));
    this.rebuildLaneKeyMap();
    this.renderer.setLaneKeyLabels(this.laneKeys.map(binding => binding.label));
    try {
      localStorage.setItem('meowcan.laneKeys.v1', JSON.stringify(this.laneKeys));
    } catch {
      // Keep the immediately applied bindings for this session if storage is unavailable.
    }
  }

  private initKeySettings(): void {
    const modal = document.getElementById('settings-modal');
    const open = document.getElementById('btn-settings');
    const close = document.getElementById('btn-close-settings');
    const closeAction = document.getElementById('btn-close-settings-action');
    const reset = document.getElementById('btn-reset-keys');
    if (!modal || !open || !close || !closeAction || !reset) return;

    const closeModal = () => {
      modal.classList.remove('active');
      this.capturingLane = null;
      open.focus();
    };
    open.addEventListener('click', () => {
      this.capturingLane = null;
      this.renderKeySettings();
      modal.classList.add('active');
      close.focus();
      this.audio.playSfx('click');
    });
    close.addEventListener('click', closeModal);
    closeAction.addEventListener('click', () => {
      closeModal();
      this.audio.playSfx('click');
    });
    reset.addEventListener('click', () => {
      this.capturingLane = null;
      this.applyLaneKeyBindings(DEFAULT_LANE_KEYS);
      this.renderKeySettings('已恢复默认键位，设置已生效');
      this.audio.playSfx('click');
    });

    window.addEventListener('keydown', event => {
      if (!modal.classList.contains('active')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeModal();
        return;
      }
      if (event.key === 'Tab' && this.capturingLane === null) {
        const focusable = [...modal.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )].filter(element => element.offsetParent !== null);
        const first = focusable[0];
        const last = focusable.at(-1);
        if (first && last && event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (first && last && !event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      if (this.capturingLane === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.code || event.code === 'Unidentified') {
        this.renderKeySettings('浏览器无法识别这个键，请换一个键');
        return;
      }
      const lane = this.capturingLane;
      const nextBindings = this.laneKeys.map(binding => ({ ...binding }));
      const duplicateLane = nextBindings.findIndex(binding => binding.code === event.code);
      const replacement = { code: event.code, label: keyLabel(event) };
      if (duplicateLane >= 0 && duplicateLane !== lane) {
        nextBindings[duplicateLane] = nextBindings[lane];
      }
      nextBindings[lane] = replacement;
      this.capturingLane = null;
      this.applyLaneKeyBindings(nextBindings);
      this.renderKeySettings(`第 ${lane + 1} 轨已设为 ${replacement.label}，设置已生效`);
      this.audio.playSfx('click');
    }, true);
  }

  private initSkinColorSettings(): void {
    const main = document.getElementById('settings-main-view');
    const editor = document.getElementById('settings-color-view');
    const open = document.getElementById('btn-skin-color');
    const back = document.getElementById('btn-skin-color-back');
    const done = document.getElementById('btn-skin-color-done');
    const reset = document.getElementById('btn-skin-color-reset');
    const title = document.getElementById('settings-title');
    const subtitle = document.getElementById('settings-subtitle');
    if (!main || !editor || !open || !back || !done || !reset || !title || !subtitle) return;
    const keys = ['hue', 'saturation', 'brightness'] as const;
    const inputs = Object.fromEntries(keys.map(key => [key,
      document.getElementById(`skin-color-${key}`) as HTMLInputElement])) as Record<typeof keys[number], HTMLInputElement>;
    const outputs = Object.fromEntries(keys.map(key => [key,
      document.getElementById(`skin-color-${key}-value`) as HTMLOutputElement])) as Record<typeof keys[number], HTMLOutputElement>;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const values = () => ({
      hue: Number(inputs.hue.value),
      saturation: Number(inputs.saturation.value),
      brightness: Number(inputs.brightness.value)
    });
    const display = () => {
      outputs.hue.value = `${inputs.hue.value}°`;
      outputs.saturation.value = `${inputs.saturation.value}%`;
      outputs.brightness.value = `${inputs.brightness.value}%`;
    };
    const apply = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      this.renderer.setSkinColor(values());
      localStorage.setItem('meowcan.skinColor', JSON.stringify(this.renderer.getSkinColor()));
    };
    const show = (editing: boolean) => {
      main.hidden = editing;
      editor.hidden = !editing;
      title.textContent = editing ? '皮肤调色' : '游戏设置';
      subtitle.textContent = editing ? '调整色相、饱和度与亮度' : '调整外观、音色与操作方式';
      if (editing) {
        const color = this.renderer.getSkinColor();
        for (const key of keys) inputs[key].value = String(color[key]);
        display();
        back.focus();
      } else {
        apply();
        open.focus();
      }
    };
    open.addEventListener('click', () => { show(true); this.audio.playSfx('click'); });
    back.addEventListener('click', () => { show(false); this.audio.playSfx('click'); });
    done.addEventListener('click', () => { show(false); this.audio.playSfx('click'); });
    reset.addEventListener('click', () => {
      for (const key of keys) inputs[key].value = '0';
      display();
      apply();
      this.audio.playSfx('click');
    });
    for (const key of keys) {
      inputs[key].addEventListener('input', () => {
        display();
        if (timer) clearTimeout(timer);
        timer = setTimeout(apply, 90);
      });
      inputs[key].addEventListener('change', apply);
    }
    document.getElementById('btn-settings')?.addEventListener('click', () => {
      if (!editor.hidden) show(false);
    });
  }

  private initJudgmentSfxSettings(): void {
    const toggle = document.getElementById('judgment-sfx-toggle') as HTMLInputElement | null;
    if (!toggle) return;
    toggle.checked = this.judgmentSfxEnabled;
    toggle.addEventListener('change', () => {
      this.judgmentSfxEnabled = toggle.checked;
      try {
        localStorage.setItem(JUDGMENT_SFX_STORAGE_KEY, String(toggle.checked));
      } catch {
        // The setting still applies until this page is closed.
      }
    });
  }

  private async initAudioSettings(): Promise<void> {
    const select = document.getElementById('audio-source-select') as HTMLSelectElement | null;
    const count = document.getElementById('soundfont-count');
    const meta = document.getElementById('soundfont-meta');
    const downloadPrompt = document.getElementById('soundfont-download-prompt');
    const downloadTitle = document.getElementById('soundfont-download-title');
    const downloadCopy = document.getElementById('soundfont-download-copy');
    const cancelDownload = document.getElementById('btn-cancel-soundfont-download') as HTMLButtonElement | null;
    const confirmDownload = document.getElementById('btn-confirm-soundfont-download') as HTMLButtonElement | null;
    const loading = document.getElementById('soundfont-loading');
    const progress = document.getElementById('soundfont-loading-progress') as HTMLProgressElement | null;
    const percent = document.getElementById('soundfont-loading-percent');
    const label = document.getElementById('soundfont-loading-label');
    const detail = document.getElementById('soundfont-loading-detail');
    const status = document.getElementById('audio-source-status');
    const localFile = document.getElementById('local-soundfont-file') as HTMLInputElement | null;
    if (!select || !count || !meta || !downloadPrompt || !downloadTitle || !downloadCopy
      || !cancelDownload || !confirmDownload || !loading || !progress
      || !percent || !label || !detail || !status || !localFile) return;

    const PROCEDURAL = 'procedural';
    let committedValue = PROCEDURAL;
    let pendingPack: SoundFontPack | null = null;
    let detailRequest = 0;

    const setLoading = (active: boolean) => {
      this.isAudioSourceLoading = active;
      loading.classList.toggle('hidden', !active);
      select.disabled = active;
      cancelDownload.disabled = active;
      confirmDownload.disabled = active;
      localFile.disabled = active;
      this.syncArcadeControls();
    };

    const hideDownloadPrompt = () => {
      pendingPack = null;
      downloadPrompt.classList.add('hidden');
    };

    const syncOptionDetails = async (value: string) => {
      const request = ++detailRequest;
      if (value === PROCEDURAL) {
        meta.textContent = '无需下载，使用浏览器实时合成音色。';
        return;
      }
      const pack = this.soundFonts.find(item => item.id === value);
      if (!pack) return;
      const cached = isLocalSoundFont(pack) || await isSoundFontStored(pack.id)
        || await isAssetCached(pack.url);
      if (request !== detailRequest) return;
      meta.textContent = cached
        ? `${pack.filename} · ${formatBytes(pack.sizeBytes)} · 已保存在此浏览器`
        : `${pack.filename} · ${formatBytes(pack.sizeBytes)} · 尚未下载`;
    };

    const activateSoundFont = async (pack: SoundFontPack): Promise<boolean> => {
      if (this.isAudioSourceLoading) return false;
      hideDownloadPrompt();
      const unavailable = soundFontUnavailableReason();
      if (unavailable) {
        status.textContent = unavailable;
        select.value = committedValue;
        return false;
      }
      const commitSelection = () => {
        this.preferredAudioSource = 'soundfont';
        this.preferredSoundFontId = pack.id;
        committedValue = pack.id;
        saveAudioSourcePreference('soundfont');
        saveSoundFontPreference(pack.id);
        status.textContent = `已选择 ${pack.name}；开始演奏时只提取本曲所需采样。`;
        meta.textContent = `${pack.filename} · ${formatBytes(pack.sizeBytes)} · 已保存，按曲目加载`;
        this.audio.playSfx('click');
      };
      if (isLocalSoundFont(pack)) {
        commitSelection();
        return true;
      }
      setLoading(true);
      progress.value = 0;
      percent.textContent = '0%';
      label.textContent = `正在保存 ${pack.name}…`;
      detail.textContent = '准备下载或迁移旧缓存…';
      status.textContent = '音色库保存期间暂时不能开始演奏；可以关闭设置继续浏览。';
      try {
        void requestPersistentStorage();
        await storeDownloadedSoundFont(pack, (loadedBytes, totalBytes) => {
          const value = totalBytes > 0
            ? Math.round(loadedBytes / totalBytes * 100)
            : 0;
          progress.value = value;
          percent.textContent = `${value}%`;
          detail.textContent = `${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)}`;
        });
        commitSelection();
        return true;
      } catch (error) {
        console.error('Could not load SoundFont:', error);
        status.textContent = `音源加载失败：${error instanceof Error ? error.message : '未知错误'}。已保留原来的发声方式。`;
        select.value = committedValue;
        void syncOptionDetails(committedValue);
        return false;
      } finally {
        setLoading(false);
      }
    };

    const requestSoundFont = async (pack: SoundFontPack) => {
      const unavailable = soundFontUnavailableReason();
      if (unavailable) {
        status.textContent = unavailable;
        select.value = committedValue;
        return;
      }
      const cached = isLocalSoundFont(pack) || await isSoundFontStored(pack.id)
        || await isAssetCached(pack.url);
      if (select.value !== pack.id) return;
      if (cached) {
        await activateSoundFont(pack);
        return;
      }
      pendingPack = pack;
      downloadTitle.textContent = `下载 ${pack.name}？`;
      downloadCopy.textContent = `首次保存 ${formatBytes(pack.sizeBytes)} 到浏览器；演奏时只加载本曲所需采样。`;
      downloadPrompt.classList.remove('hidden');
      status.textContent = '当前尚未下载；只有确认后才会开始传输。';
    };

    try {
      const [catalog, local] = await Promise.allSettled([fetchSoundFontCatalog(), listLocalSoundFonts()]);
      this.soundFonts = [
        ...(catalog.status === 'fulfilled' ? catalog.value : []),
        ...(local.status === 'fulfilled' ? local.value : []),
      ];
      if (catalog.status === 'rejected') console.warn('Could not read SoundFont catalog:', catalog.reason);
      if (local.status === 'rejected') {
        console.warn('Could not read local SoundFonts:', local.reason);
        status.textContent = '无法读取已导入的音色库，请检查浏览器存储权限。';
      }
      const fallback = this.soundFonts[0];
      if (!this.soundFonts.some(pack => pack.id === this.preferredSoundFontId)) {
        this.preferredSoundFontId = fallback?.id ?? null;
        if (fallback) saveSoundFontPreference(fallback.id);
      }
      const proceduralOption = document.createElement('option');
      proceduralOption.value = PROCEDURAL;
      proceduralOption.textContent = '轻量合成 · 无需下载';
      select.replaceChildren(proceduralOption, ...this.soundFonts.map(pack => {
        const option = document.createElement('option');
        option.value = pack.id;
        option.textContent = `${pack.name} · ${formatBytes(pack.sizeBytes)}${isLocalSoundFont(pack) ? ' · 本地' : ''}`;
        return option;
      }));
      count.textContent = this.soundFonts.length > 0
        ? `轻量合成 + ${this.soundFonts.length} 个音源包`
        : '当前仅有轻量合成';

      const rememberedPack = this.getPreferredSoundFont();
      if (this.preferredAudioSource === 'soundfont' && rememberedPack
        && (isLocalSoundFont(rememberedPack) || await isSoundFontStored(rememberedPack.id)
          || await isAssetCached(rememberedPack.url))) {
        committedValue = rememberedPack.id;
        select.value = rememberedPack.id;
        status.textContent = `已选择 ${rememberedPack.name}；开始演奏时只提取本曲所需采样。`;
      } else {
        if (this.preferredAudioSource === 'soundfont') {
          status.textContent = '音色库缓存不可用，已恢复轻量合成。';
        }
        this.preferredAudioSource = 'procedural';
        saveAudioSourcePreference('procedural');
        committedValue = PROCEDURAL;
        select.value = PROCEDURAL;
      }
      select.disabled = false;
    } catch (error) {
      console.warn('Could not read SoundFont catalog:', error);
      count.textContent = '音源目录读取失败';
      select.replaceChildren(new Option('轻量合成 · 无需下载', PROCEDURAL));
      select.disabled = false;
      this.preferredAudioSource = 'procedural';
      saveAudioSourcePreference('procedural');
      status.textContent = error instanceof Error ? error.message : '音源目录读取失败。';
    }

    select.onchange = () => {
      hideDownloadPrompt();
      void syncOptionDetails(select.value);
      if (select.value === PROCEDURAL) {
        this.preferredAudioSource = 'procedural';
        committedValue = PROCEDURAL;
        saveAudioSourcePreference('procedural');
        void this.audio.setSoundSource('procedural');
        status.textContent = '已启用轻量合成，无需下载。';
        this.audio.playSfx('click');
        return;
      }
      const pack = this.soundFonts.find(item => item.id === select.value);
      if (pack) void requestSoundFont(pack);
    };
    cancelDownload.onclick = () => {
      hideDownloadPrompt();
      select.value = committedValue;
      void syncOptionDetails(committedValue);
      status.textContent = '已取消下载，继续使用原来的发声方式。';
      select.focus();
    };
    confirmDownload.onclick = () => {
      const pack = pendingPack;
      if (pack) void activateSoundFont(pack);
    };
    localFile.onchange = async () => {
      const file = localFile.files?.[0];
      if (!file || this.isAudioSourceLoading) return;
      const unavailable = soundFontUnavailableReason();
      if (unavailable) {
        status.textContent = unavailable;
        localFile.value = '';
        return;
      }
      setLoading(true);
      status.textContent = `正在保存 ${file.name}…`;
      let pack: SoundFontPack;
      try {
        void requestPersistentStorage();
        pack = await importLocalSoundFont(file);
        this.soundFonts.push(pack);
        select.add(new Option(`${pack.name} · ${formatBytes(pack.sizeBytes)} · 本地`, pack.id));
        count.textContent = `轻量合成 + ${this.soundFonts.length} 个音源包`;
        select.value = pack.id;
      } catch (error) {
        status.textContent = `导入失败：${error instanceof Error ? error.message : '无法保存文件'}`;
        return;
      } finally {
        localFile.value = '';
        setLoading(false);
      }
      await activateSoundFont(pack);
    };
    await syncOptionDetails(committedValue);
  }

  private getPreferredSoundFont(): SoundFontPack | null {
    return this.soundFonts.find(pack => pack.id === this.preferredSoundFontId)
      ?? this.soundFonts[0]
      ?? null;
  }

  private renderKeySettings(status = '点击轨道后，按下任意一个键'): void {
    const list = document.getElementById('key-binding-list');
    const statusEl = document.getElementById('key-binding-status');
    if (!list) return;
    list.replaceChildren(...this.laneKeys.map((binding, lane) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'key-binding';
      button.classList.toggle('active', lane === this.capturingLane);
      const laneLabel = document.createElement('small');
      laneLabel.textContent = `轨道 ${lane + 1}`;
      const key = document.createElement('kbd');
      key.textContent = lane === this.capturingLane ? '按键…' : binding.label;
      button.append(laneLabel, key);
      button.addEventListener('click', () => {
        this.capturingLane = lane;
        this.renderKeySettings(`请按下第 ${lane + 1} 轨的新按键`);
      });
      return button;
    }));
    if (statusEl) statusEl.textContent = status;
  }

  private setupEventListeners(): void {
    document.getElementById('btn-practice')!.onclick = () => {
      if (this.round.state === 'playing' || this.isPreparingRound || this.isAudioSourceLoading) return;
      this.practiceEnabled = !this.practiceEnabled;
      this.syncPracticeControls();
    };
    document.getElementById('btn-practice-pause')!.onclick = () => {
      if (this.roundIsPractice && this.round.state === 'playing' && !this.practiceDrag) {
        this.setPracticePaused(!this.practicePaused);
      }
    };
    document.getElementById('btn-practice-loop-start')!.onclick = () => {
      if (!this.canSelectPracticeLoop()) return;
      this.setPracticePaused(true);
      this.audio.setPlaybackEnd(null);
      this.practiceLoop.setStart(Math.max(0, Math.min(this.roundEndSec, this.audio.getCurrentTime())));
      this.practiceLoopError = '';
      this.syncPracticeControls();
    };
    document.getElementById('btn-practice-loop-end')!.onclick = () => {
      if (!this.canSelectPracticeLoop()) return;
      this.setPracticePaused(true);
      if (!this.practiceLoop.setEnd(Math.min(this.roundEndSec, this.audio.getCurrentTime()))) {
        this.practiceLoopError = '终点应在起点之后，至少相隔 0.1 秒。';
        this.syncPracticeControls();
        return;
      }
      this.practiceLoopError = '';
      const range = this.practiceLoop.range!;
      this.audio.setPlaybackEnd(range.endSec);
      this.seekPractice(range.startSec);
      this.setPracticePaused(false);
    };
    document.getElementById('btn-practice-loop-clear')!.onclick = () => {
      if (this.canSelectPracticeLoop()) this.clearPracticeLoop();
    };
    const rateInput = document.getElementById('practice-rate') as HTMLInputElement;
    rateInput.oninput = () => this.changePracticeRate(Number(rateInput.value));
    const seekInput = document.getElementById('practice-seek') as HTMLInputElement;
    seekInput.oninput = () => {
      if (!this.roundIsPractice || this.round.state !== 'playing') return;
      const paused = this.practicePaused;
      this.setPracticePaused(true);
      this.seekPractice(Number(seekInput.value));
      this.setPracticePaused(paused);
    };
    document.querySelectorAll<HTMLButtonElement>('[data-practice-rate]').forEach(button => {
      button.onclick = () => this.changePracticeRate(Number(button.dataset.practiceRate));
    });
    document.getElementById('btn-arcade-start')!.onclick = () => this.playSong();
    document.getElementById('btn-arcade-abort')!.onclick = () => this.abortSong();
    document.getElementById('btn-portrait-start')!.onclick = () => this.playSong();
    document.getElementById('btn-portrait-abort')!.onclick = () => this.abortSong();

    // Keyboard handlers
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLElement && (e.target.matches('input, textarea, select') || e.target.isContentEditable)) return;
      if (document.getElementById('song-modal')!.classList.contains('active')) return;
      if (document.getElementById('settings-modal')?.classList.contains('active')) return;
      if (e.code === 'Space') {
        e.preventDefault(); // Prevent page scroll
      }

      if (e.code === 'Escape' && this.round.state === 'playing') {
        e.preventDefault();
        this.abortSong();
        return;
      }

      // Space remains the centre lane while playing, and starts a round while idle.
      if (e.code === 'Space' && this.round.state !== 'playing') {
        if (!e.repeat) void this.playSong();
        return;
      }

      if (e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        if (this.round.state === 'playing') {
          this.changeSpeed(e.code === 'ArrowUp' || e.code === 'ArrowRight' ? 1 : -1);
        } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
          void this.selectPlaylistItem(this.currentPlaylistIndex + (e.code === 'ArrowUp' ? -1 : 1));
        } else {
          this.changeSpeed(e.code === 'ArrowLeft' ? -1 : 1);
        }
        return;
      }

      // A configured play key wins over the remaining global shortcuts while a round is active.
      const mappedLane = this.laneKeyMap.get(e.code);
      if (mappedLane !== undefined && this.round.state === 'playing') {
        e.preventDefault();
        if (this.practicePaused || this.audio.getCurrentTime() < 0) return;
        if (!this.activeKeys.has(e.code)) {
          const alreadyPressed = this.isLanePressed(mappedLane);
          this.activeKeys.set(e.code, mappedLane);
          if (!alreadyPressed) this.handlePlayerKeyDown(mappedLane);
        }
        return;
      }

      // Keep the existing alternate speed shortcuts.
      if (e.code === 'PageUp' || e.code === 'Equal' || e.code === 'NumpadAdd') {
        e.preventDefault();
        this.changeSpeed(1);
        return;
      }
      if (e.code === 'PageDown' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        this.changeSpeed(-1);
        return;
      }

    });

    window.addEventListener('keyup', (e) => {
      if (this.activeKeys.has(e.code)) {
        e.preventDefault();
        const lane = this.activeKeys.get(e.code)!;
        this.activeKeys.delete(e.code);
        if (!this.isLanePressed(lane)) this.handlePlayerKeyUp(lane);
      }
    });

    window.addEventListener('blur', () => this.releaseInputs());
    const canvas = this.renderer.getApp().canvas;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', (e) => {
      const scene = this.renderer.clientToScene(e.clientX, e.clientY);
      const layout = this.renderer.getLayout();
      if (e.pointerType === 'mouse' && e.button === 0 && this.roundIsPractice
        && this.round.state === 'playing' && this.currentSong && !this.practiceDrag
        && scene.x >= layout.playX && scene.x < layout.playX + layout.laneWidth * layout.laneCount
        && scene.y >= layout.playY && scene.y < layout.judgeY) {
        e.preventDefault();
        const wasPaused = this.practicePaused;
        this.setPracticePaused(true);
        this.practiceDrag = { pointerId: e.pointerId, y: scene.y,
          tick: secondsToMusicTick(this.audio.getCurrentTime(), this.currentSong.tempoMap), wasPaused };
        this.syncPracticeControls();
        canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = 'grabbing';
        return;
      }
      if (this.round.state !== 'playing') {
        const direction = this.renderer.hitTestPlaylistArrow(scene.x, scene.y);
        if (direction !== 0) {
          e.preventDefault();
          void this.selectPlaylistItem(this.currentPlaylistIndex + direction);
          return;
        }
      }
      const playlistIndex = this.renderer.hitTestPlaylistItem(scene.x, scene.y);
      if (playlistIndex >= 0 && this.round.state !== 'playing') {
        e.preventDefault();
        void this.selectPlaylistItem(playlistIndex);
        return;
      }
      const lane = e.pointerType === 'touch'
        ? this.renderer.hitTestTouchLane(scene.x, scene.y)
        : this.renderer.hitTestKey(scene.x, scene.y);
      if (lane < 0 || this.round.state !== 'playing' || this.practicePaused || this.audio.getCurrentTime() < 0) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const alreadyPressed = this.isLanePressed(lane);
      this.activeKeys.set(`pointer:${e.pointerId}`, lane);
      if (!alreadyPressed) this.handlePlayerKeyDown(lane);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.practiceDrag?.pointerId === e.pointerId && this.currentSong) {
        e.preventDefault();
        const scene = this.renderer.clientToScene(e.clientX, e.clientY);
        const tick = this.practiceDrag.tick + (scene.y - this.practiceDrag.y) * (16 - this.renderer.speedGear);
        this.seekPractice(tickToSeconds(tick, this.currentSong.tempoMap));
        return;
      }
      const key = `pointer:${e.pointerId}`;
      const previousLane = this.activeKeys.get(key);
      if (previousLane === undefined || (e.pointerType !== 'touch' && this.renderer.getSkin() !== 'mobile')) return;
      const scene = this.renderer.clientToScene(e.clientX, e.clientY);
      const nextLane = e.pointerType === 'touch'
        ? this.renderer.hitTestTouchLane(scene.x, scene.y)
        : this.renderer.hitTestKey(scene.x, scene.y);
      if (nextLane < 0 || nextLane === previousLane) return;
      this.activeKeys.delete(key);
      if (!this.isLanePressed(previousLane)) this.handlePlayerKeyUp(previousLane);
      const alreadyPressed = this.isLanePressed(nextLane);
      this.activeKeys.set(key, nextLane);
      if (!alreadyPressed) this.handlePlayerKeyDown(nextLane);
    });
    const releasePointer = (e: PointerEvent) => {
      if (this.practiceDrag?.pointerId === e.pointerId) {
        const wasPaused = this.practiceDrag.wasPaused;
        this.practiceDrag = null;
        canvas.style.cursor = '';
        if (this.round.state === 'playing') this.setPracticePaused(wasPaused);
        return;
      }
      const key = `pointer:${e.pointerId}`;
      const lane = this.activeKeys.get(key);
      if (lane === undefined) return;
      this.activeKeys.delete(key);
      if (!this.isLanePressed(lane)) this.handlePlayerKeyUp(lane);
    };
    canvas.addEventListener('pointerup', releasePointer);
    canvas.addEventListener('pointercancel', releasePointer);
    canvas.addEventListener('lostpointercapture', releasePointer);
    canvas.addEventListener('wheel', (e) => {
      const scene = this.renderer.clientToScene(e.clientX, e.clientY);
      if (!this.renderer.hitTestPlaylistScreen(scene.x, scene.y)
        || this.round.state === 'playing' || this.playlist.length === 0 || e.deltaY === 0) return;
      e.preventDefault();
      const nextIndex = Math.max(0, Math.min(
        this.playlist.length - 1,
        this.currentPlaylistIndex + (e.deltaY > 0 ? 1 : -1)
      ));
      void this.selectPlaylistItem(nextIndex);
    }, { passive: false });

    // UI Buttons
    const openSongModal = (tab?: SongTab) => {
      this.audio.playSfx('click');
      if (tab) this.switchTab(tab);
      document.getElementById('song-modal')!.classList.add('active');
    };
    document.getElementById('btn-song-select')!.onclick = () => openSongModal();
    document.getElementById('btn-portrait-playlist')!.onclick = () => openSongModal('playlist');
    document.getElementById('btn-portrait-catalog')!.onclick = () => openSongModal('catalog');
    document.getElementById('btn-portrait-prev')!.onclick = () => {
      void this.selectPlaylistItem(this.currentPlaylistIndex - 1);
    };
    document.getElementById('btn-portrait-next')!.onclick = () => {
      void this.selectPlaylistItem(this.currentPlaylistIndex + 1);
    };

    // Speed Controls
    this.updateSpeedUI();
    document.getElementById('btn-speed-up')!.onclick = () => {
      this.changeSpeed(1);
    };
    document.getElementById('btn-speed-down')!.onclick = () => {
      this.changeSpeed(-1);
    };
    const speedDisplay = document.getElementById('speed-display');
    if (speedDisplay) {
      speedDisplay.onclick = () => {
        if (this.renderer.speedGear !== 8) {
          const delta = 8 - this.renderer.speedGear;
          this.changeSpeed(delta);
        }
      };
    }

    // Auto Play Toggle
    const autoBtn = document.getElementById('btn-auto')!;
    autoBtn.onclick = () => {
      this.isAutoPlay = !this.isAutoPlay;
      if (this.isAutoPlay && this.round.state === 'playing') {
        this.roundUsedAutoPlay = true;
        const status = document.getElementById('score-save-status');
        if (status) status.textContent = this.roundIsPractice ? '练习成绩不计入任何排行' : '本局已使用自动演奏，成绩不计入排行榜';
      }
      this.releaseInputs();
      this.autoPlayIndex = 0;
      this.autoSoundIndex = 0;
      autoBtn.textContent = this.isAutoPlay ? '自动演奏: 开' : '自动演奏: 关';
      autoBtn.classList.toggle('active', this.isAutoPlay);
      autoBtn.setAttribute('aria-pressed', String(this.isAutoPlay));
      this.renderer.setAutoPlay(this.isAutoPlay);
      this.audio.playSfx('click');
    };

    // Skin controls
    const skinSelect = document.getElementById('btn-skin') as HTMLSelectElement | null;
    if (skinSelect) {
      const status = document.getElementById('skin-status')!;
      const syncSkinLabel = () => {
        const skin = this.renderer.getSkin();
        document.body.dataset.skin = skin;
        document.querySelector('meta[name="theme-color"]')?.setAttribute(
          'content', skin === 'classic' ? '#edbed5' : skin === 'prism' ? '#070d21' : '#07101d'
        );
        skinSelect.value = skin;
        const labels = { classic: '粉色', metallic: '金属', prism: '棱镜 3D', mobile: '移动端' };
        document.getElementById('game-wrapper')?.setAttribute('aria-label', labels[skin] + '七键打歌界面');
      };
      syncSkinLabel();
      skinSelect.onchange = async () => {
        const next = skinSelect.value as SkinId;
        if (skinSelect.disabled || this.isSkinLoading || this.round.state === 'playing') {
          syncSkinLabel();
          return;
        }
        this.isSkinLoading = true;
        this.syncArcadeControls();
        status.textContent = next === 'prism' ? '正在加载棱镜…' : '';
        try {
          if (next === 'prism') await this.renderer.preparePrism();
          this.renderer.setSkin(next);
          status.textContent = '';
          this.audio.playSfx('click');
          try { localStorage.setItem('meowcan.skin', next); } catch { /* session only */ }
        } catch (error) {
          console.warn('[MeowCan] Cannot switch cabinet.', error);
          status.textContent = '皮肤加载失败，请重试';
        } finally {
          this.isSkinLoading = false;
          syncSkinLabel();
          this.syncArcadeControls();
        }
      };
    }

    const noteSkinButton = document.getElementById('btn-note-skin');
    if (noteSkinButton) {
      const syncNoteSkinLabel = () => {
        noteSkinButton.textContent = this.renderer.getNoteSkin() === 'base1'
          ? '音符: 扁平' : '音符: 花形';
      };
      syncNoteSkinLabel();
      noteSkinButton.onclick = async () => {
        const next = this.renderer.getNoteSkin() === 'base1' ? 'base0' : 'base1';
        await this.renderer.setNoteSkin(next);
        localStorage.setItem('meowcan.noteSkin', next);
        syncNoteSkinLabel();
        this.audio.playSfx('click');
      };
    }

    // Restart
    document.getElementById('btn-restart')!.onclick = () => {
      this.restartSong();
    };
  }

  private syncPracticeControls(): void {
    const active = this.round.state === 'playing';
    const toggle = document.getElementById('btn-practice') as HTMLButtonElement;
    if (!toggle) return;
    toggle.disabled = active || this.isPreparingRound || this.isAudioSourceLoading || !this.isBootReady;
    toggle.textContent = `练习模式：${this.practiceEnabled ? '开' : '关'}`;
    toggle.classList.toggle('active', this.practiceEnabled);
    toggle.setAttribute('aria-pressed', String(this.practiceEnabled));
    document.getElementById('practice-controls')!.hidden = !this.practiceEnabled;
    document.getElementById('practice-mode-hint')!.textContent = active ? '本局模式已锁定，结束后可切换' : '仅可在开始前切换';
    const pause = document.getElementById('btn-practice-pause') as HTMLButtonElement;
    pause.disabled = !active || !this.roundIsPractice || !!this.practiceDrag;
    pause.textContent = this.practicePaused ? '继续' : '暂停';
    const seek = document.getElementById('practice-seek') as HTMLInputElement;
    seek.disabled = !active || !this.roundIsPractice;
    seek.max = String(this.roundEndSec || 1);
    (document.getElementById('practice-rate') as HTMLInputElement).value = String(this.practiceRate);
    document.getElementById('practice-rate-value')!.textContent = `${this.practiceRate.toFixed(2)}×`;
    document.querySelectorAll<HTMLButtonElement>('[data-practice-rate]').forEach(button => {
      button.classList.toggle('active', Number(button.dataset.practiceRate) === this.practiceRate);
    });
    const range = this.practiceLoop.range;
    const start = this.practiceLoop.startSec;
    const enabled = this.canSelectPracticeLoop();
    (document.getElementById('btn-practice-loop-start') as HTMLButtonElement).disabled = !enabled;
    (document.getElementById('btn-practice-loop-end') as HTMLButtonElement).disabled = !enabled || start === null;
    (document.getElementById('btn-practice-loop-clear') as HTMLButtonElement).disabled = !enabled || start === null;
    document.getElementById('practice-loop-range')!.textContent = range
      ? `${formatPracticeTime(range.startSec)} → ${formatPracticeTime(range.endSec)} · ${this.practicePaused ? '已暂停' : '重复中'}`
      : start !== null ? `起点 ${formatPracticeTime(start)} → 待选终点` : '未选择';
    document.getElementById('practice-loop-hint')!.textContent = this.practiceLoopError || (range
      ? '到终点自动回到起点，可随时暂停或取消。'
      : start !== null ? '已暂停：拖到终点，再点「设终点并重复」。' : '拖动谱面或进度条定位，再设置起点。');
  }

  private canSelectPracticeLoop(): boolean {
    return this.roundIsPractice && this.round.state === 'playing' && !this.practiceDrag;
  }

  private clearPracticeLoop(): void {
    this.practiceLoop.clear();
    this.practiceLoopError = '';
    this.audio.setPlaybackEnd(null);
    this.syncPracticeControls();
  }

  private changePracticeRate(rate: number): void {
    if (!this.practiceEnabled || !Number.isFinite(rate)) return;
    this.practiceRate = Math.max(0.25, Math.min(2, rate));
    if (this.roundIsPractice && this.round.state === 'playing') {
      this.audio.setPlaybackRate(this.practiceRate);
      this.autoSoundIndex = this.currentSong?.playableNotes.findIndex(note => note.startSec >= this.audio.getTransportTime()) ?? 0;
      if (this.autoSoundIndex < 0) this.autoSoundIndex = this.currentSong!.playableNotes.length;
      this.visualClock.reset();
    }
    this.syncPracticeControls();
  }

  private setPracticePaused(paused: boolean): void {
    this.practicePaused = paused;
    this.practicePauseRenderedTime = Number.NaN;
    if (paused) {
      this.audio.pauseSong();
    } else {
      const range = this.practiceLoop.range;
      const time = this.audio.getCurrentTime();
      if (range && (time < range.startSec || time >= range.endSec)) this.seekPractice(range.startSec);
      this.audio.resumeSong();
    }
    this.visualClock.reset();
    this.syncPracticeControls();
  }

  private seekPractice(time: number, judgmentStart = time): void {
    if (!this.currentSong || !Number.isFinite(time)) return;
    const target = Math.max(0, Math.min(this.roundEndSec, time));
    this.audio.seekSong(target);
    this.cancelInputsWithoutJudgment();
    // A loop may resume a frame past its start; keep the first notes playable.
    const segmentStart = Math.max(0, Math.min(target, judgmentStart));
    this.judgment.seek(segmentStart);
    const next = this.currentSong.playableNotes.findIndex(note => note.startSec >= segmentStart);
    this.autoPlayIndex = this.autoSoundIndex = next < 0 ? this.currentSong.playableNotes.length : next;
    this.visualClock.reset();
    this.practicePauseRenderedTime = Number.NaN;
    this.renderer.resetEffects();
    this.renderer.showCountdown(null);
  }

  private changeSpeed(delta: number): void {
    const cur = this.renderer.speedGear;
    const next = Math.max(1, Math.min(14, cur + delta));
    if (next === cur) return; // 边界不循环
    this.renderer.setSpeed(next);
    this.updateSpeedUI();
    this.audio.playSfx(delta > 0 ? 'speedup' : 'speeddown');
    try {
      localStorage.setItem('meowcan.speedGear', next.toString());
    } catch {
      // ignore
    }
    this.saveSongSpeed();
  }

  private restoreSongSpeed(filename: string): void {
    try {
      const saved = localStorage.getItem(`meowcan.speedGear.song.v1.${encodeURIComponent(filename)}`)
        ?? localStorage.getItem('meowcan.speedGear');
      if (saved !== null) {
        const gear = Number(saved);
        if (Number.isInteger(gear) && gear >= 1 && gear <= 14) {
          this.renderer.setSpeed(gear);
        }
      }
    } catch {
      // Storage may be unavailable.
    }
    this.updateSpeedUI();
  }

  private saveSongSpeed(): void {
    if (!this.currentSongFilename) return;
    try {
      localStorage.setItem(
        `meowcan.speedGear.song.v1.${encodeURIComponent(this.currentSongFilename)}`,
        this.renderer.speedGear.toString()
      );
    } catch {
      // Storage may be unavailable.
    }
  }

  private async selectPlaylistItem(index: number): Promise<void> {
    if (this.round.state === 'playing' || index < 0 || index >= this.playlist.length) return;
    if (index === this.currentPlaylistIndex) {
      this.syncArcadeControls();
      return;
    }
    this.currentPlaylistIndex = index;
    this.syncPlaylistToRenderer();
    this.audio.playSfx('click');
    await this.loadCurrentPlaylistItem(false);
  }

  private updateSpeedUI(): void {
    const gear = this.renderer.speedGear;
    const display = document.getElementById('speed-display');
    if (display) {
      display.textContent = `下落: ${gear}`;
    }
    const upBtn = document.getElementById('btn-speed-up') as HTMLButtonElement | null;
    const downBtn = document.getElementById('btn-speed-down') as HTMLButtonElement | null;
    if (upBtn) {
      upBtn.disabled = gear >= 14;
    }
    if (downBtn) {
      downBtn.disabled = gear <= 1;
    }
  }

  private handlePlayerKeyDown(lane: number, playSound = true): void {
    if (!this.isRunning || !this.currentSong || this.practicePaused) return;
    this.renderer.setLaneState(lane, true);

    const curTime = this.audio.getCurrentTime();
    // In original CanMusic (0x10022271), keysound feedback plays immediately
    // even when notes have not yet arrived, during lead-in, or outside the 600-tick window.
    const keysound = this.judgment.getKeysound(lane, curTime);
    const previousCombo = this.judgment.score.combo;
    const hit = this.judgment.onKeyDown(lane, curTime);
    this.playJudgmentSfx(previousCombo);

    if (keysound && playSound) {
      this.audio.playKeysound(
        keysound.midiNote,
        keysound.velocity,
        keysound.track,
        keysound.durationSec,
        keysound.instrument
      );
    }

    if (hit) {
      this.renderer.showHitBurst(lane, this.judgment.score.combo);
      this.renderer.showJudgement(hit.rating);
      this.renderer.updateCombo(this.judgment.score.combo);
    }
  }

  private handlePlayerKeyUp(lane: number): void {
    this.renderer.setLaneState(lane, false);
    if (!this.isRunning || !this.currentSong || this.practicePaused) return;

    const curTime = this.audio.getCurrentTime();
    const previousCombo = this.judgment.score.combo;
    const releaseResult = this.judgment.onKeyUp(lane, curTime);
    this.playJudgmentSfx(previousCombo);
    if (releaseResult) {
      this.renderer.showJudgement(releaseResult.rating);
      if (releaseResult.rating === 'COOL') this.renderer.showHitBurst(lane, this.judgment.score.combo);
      this.renderer.updateCombo(this.judgment.score.combo);
    }
  }

  private playJudgmentSfx(previousCombo: number): void {
    if (!this.judgmentSfxEnabled) return;
    const cue = judgmentSfx(previousCombo, this.judgment.score.combo);
    if (cue) this.audio.playSfx(cue);
  }

  private releaseInputs(): void {
    this.activeKeys.clear();
    this.autoReleases.clear();
    for (let lane = 0; lane < 7; lane++) this.handlePlayerKeyUp(lane);
  }

  private autoPlayIndex = 0;
  private autoSoundIndex = 0;

  private cancelInputsWithoutJudgment(): void {
    this.activeKeys.clear();
    this.autoReleases.clear();
    this.judgment.cancelActiveHolds();
    for (let lane = 0; lane < 7; lane++) this.renderer.setLaneState(lane, false);
  }

  private prepareForSongChange(): void {
    this.practicePaused = false;
    this.practiceDrag = null;
    this.renderer.showCountdown(null);
    this.isRunning = false;
    this.round.reset();
    this.scoreOvertakes.setBlocked(this.isPreparingRound);
    this.cancelInputsWithoutJudgment();
    this.audio.unloadSong();
    this.judgment.setNotes([]);
    this.clearPracticeLoop();
    this.renderer.resetEffects();
    this.renderer.hideResult();
    this.currentSong = null;
    this.currentSongId = null;
    this.currentSongFilename = null;
    this.roundUsedAutoPlay = false;
    this.renderNowPlaying(null, null);
    this.leaderboard.setSong(null);
    this.syncArcadeControls();
  }

  private finishRound(outcome: RoundOutcome): void {
    const score = this.judgment.score;
    const snapshot = createResultData(outcome, score.score, score.accuracy, score.maxCombo);
    if (!this.round.finish(snapshot)) return;
    this.scoreOvertakes.setBlocked(false);

    this.isRunning = false;
    this.practiceDrag = null;
    this.cancelInputsWithoutJudgment();
    this.audio.stopSong();
    this.renderer.resetEffects();
    this.renderer.showResult(snapshot);
    this.clearPracticeLoop();
    this.renderer.showCountdown(null);
    this.audio.playSfx('result');

    if (canSubmitLeaderboardScore(this.currentSongId, this.roundUsedAutoPlay, this.roundIsPractice)) {
      void this.leaderboard.submitScore(this.currentSongId, { ...score }, outcome)
        .finally(() => void this.refreshPopularStats());
    } else {
      if (this.roundIsPractice || this.roundUsedAutoPlay) {
        const status = document.getElementById('score-save-status');
        if (status) status.textContent = this.roundIsPractice ? '练习成绩不计入任何排行' : '自动演奏成绩不计入排行榜';
      }
      void this.refreshPopularStats();
    }

    this.syncArcadeControls();
  }

  private gameLoop(_deltaSec: number, frameMs: number): void {
    if (this.isRunning && this.currentSong) {
      // DLL expiry uses the original play-area bottom, not the BAD hit window.
      // Mobile uses classic rules. Classic: 89 + 334 - 358; metal: 51 + 380 - 368.
      const metallic = isMetalLayout(this.renderer.getSkin());
      this.judgment.setExpiryGeometry(16 - this.renderer.speedGear, metallic ? 63 : 65, metallic ? 4 : 12);
      let curTime = this.audio.getCurrentTime();
      const repeatTime = this.roundIsPractice && !this.practicePaused ? this.practiceLoop.wrap(curTime) : null;
      if (repeatTime !== null) {
        this.seekPractice(repeatTime, this.practiceLoop.range!.startSec);
        curTime = this.audio.getCurrentTime();
      }
      if (this.roundIsPractice) {
        // Match the range input's 10 ms step and compare its normalized value.
        const positionText = `${formatDuration(curTime)} / ${formatDuration(this.roundEndSec)}`;
        if (this.practicePositionEl && this.practicePositionEl.textContent !== positionText) {
          this.practicePositionEl.textContent = positionText;
        }
        if (this.practiceSeekEl) {
          const maxStep = Math.floor(Number(this.practiceSeekEl.max) * 100 + 1e-9);
          const seekValue = Math.min(maxStep, Math.round(Math.max(0, curTime) * 100)) / 100;
          if (this.practiceSeekEl.valueAsNumber !== seekValue) this.practiceSeekEl.valueAsNumber = seekValue;
        }
      }
      if (this.practicePaused) {
        if (curTime !== this.practicePauseRenderedTime || this.renderer.speedGear !== this.practicePauseRenderedGear) {
          this.practicePauseRenderedTime = curTime;
          this.practicePauseRenderedGear = this.renderer.speedGear;
          this.renderer.renderFrame(curTime, this.currentSong.playableNotes, this.judgment.score, this.currentSong.durationSec);
        }
        return;
      }
      this.renderer.showCountdown(curTime);

      // Auto-Play AI
      if (this.isAutoPlay) {
        const notes = this.currentSong.playableNotes;
        const transportTime = Math.min(this.audio.getTransportTime(), this.practiceLoop.range?.endSec ?? Infinity);
        while (this.autoSoundIndex < notes.length && notes[this.autoSoundIndex].startSec <= transportTime
          && notes[this.autoSoundIndex].startSec < (this.practiceLoop.range?.endSec ?? Infinity)) {
          const note = notes[this.autoSoundIndex++];
          if (note.judged) continue;
          const keysound = this.judgment.getKeysound(note.lane, note.startSec);
          if (keysound) this.audio.playKeysound(
            keysound.midiNote, keysound.velocity, keysound.track,
            keysound.durationSec, keysound.instrument);
        }
        for (const [lane, releaseTime] of this.autoReleases) {
          if (curTime >= releaseTime) {
            this.handlePlayerKeyUp(lane);
            this.autoReleases.delete(lane);
          }
        }
        while (this.autoPlayIndex < notes.length) {
          const note = notes[this.autoPlayIndex];
          if (note.startSec > curTime) break;
          this.autoPlayIndex++;
          if (!note.judged) {
            // Auto hit
            this.handlePlayerKeyDown(note.lane, false);
            if (note.judged) this.autoReleases.set(note.lane,
              note.isLong ? note.startSec + note.durationSec : curTime + 0.08);
          }
        }
      }

      // Check misses & hold ticks
      const previousCombo = this.judgment.score.combo;
      const { misses } = this.judgment.update(curTime);
      this.playJudgmentSfx(previousCombo);
      for (const miss of misses) {
        this.renderer.showJudgement('MISS');
        this.renderer.updateCombo(0);
      }
      this.renderer.updateCombo(this.judgment.score.combo);

      // Render the WebGL stage
      this.renderer.renderFrame(
        this.visualClock.sample(curTime, frameMs, this.audio.getPlaybackRate()),
        this.currentSong.playableNotes,
        this.judgment.score,
        this.currentSong.durationSec
      );

      // Check song completion
      if (curTime > this.roundEndSec) {
        this.finishRound(getRoundOutcome(this.judgment.score.accuracy));
      }
    }
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(seconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(seconds));
  const min = Math.floor(totalSeconds / 60);
  const sec = totalSeconds % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function formatPracticeTime(seconds: number): string {
  const centiseconds = Math.round(Math.max(0, seconds) * 100);
  return `${formatDuration(centiseconds / 100)}.${String(centiseconds % 100).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const AUDIO_SOURCE_STORAGE_KEY = 'meowcan.audioSource';
const SOUND_FONT_STORAGE_KEY = 'meowcan.soundFont';
const JUDGMENT_SFX_STORAGE_KEY = 'meowcan.judgmentSfx.v1';

function loadJudgmentSfxPreference(): boolean {
  try {
    return localStorage.getItem(JUDGMENT_SFX_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function loadAudioSourcePreference(): 'procedural' | 'soundfont' {
  try {
    return localStorage.getItem(AUDIO_SOURCE_STORAGE_KEY) === 'soundfont' ? 'soundfont' : 'procedural';
  } catch {
    return 'procedural';
  }
}

function saveAudioSourcePreference(source: 'procedural' | 'soundfont'): void {
  try {
    localStorage.setItem(AUDIO_SOURCE_STORAGE_KEY, source);
  } catch {
    // The selection remains active for this page when storage is unavailable.
  }
}

function loadSoundFontPreference(): string | null {
  try {
    return localStorage.getItem(SOUND_FONT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveSoundFontPreference(id: string): void {
  try {
    localStorage.setItem(SOUND_FONT_STORAGE_KEY, id);
  } catch {
    // The selection remains active for this page when storage is unavailable.
  }
}

async function initGame(): Promise<void> {
  await initializeAssetCache();
  const game = new CanMusicGame();
  game.start().catch((err) => game.showBootFailure(err));
  (window as unknown as { __canMusicGame: CanMusicGame }).__canMusicGame = game;
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => { void initGame(); });
} else {
  void initGame();
}
