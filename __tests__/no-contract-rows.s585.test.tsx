/** #585: a scene with drum tracks but no contract still lists them; only adding new tracks waits for a contract. */
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { PluginHost, PluginTrackHandle, PluginUIProps } from '@signalsandsorcery/plugin-sdk';

// ---------------------------------------------------------------------------
// SDK stubs. The factory runs when the panel module is first required, so it
// may only reference the `mock*` values lazily (inside functions).
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyFn = (...args: any[]) => any;

// Swapped per test: what usePanelBus returns. One object for the whole mount,
// so notifyTracksChanged keeps one identity, like the real hook's callback.
let mockPanelBus: Record<string, unknown> = {};

// Stable across renders: loadTracks lists soundHistory in its deps, so a new
// object per render would re-create loadTracks (and re-load) every render.
const mockSoundHistory = {
  record: (): void => {},
  undo: async (): Promise<boolean> => false,
  restoreTo: async (): Promise<boolean> => false,
  list: () => ({ entries: [], cursor: -1 }),
  canUndo: (): boolean => false,
  clear: (): void => {},
  reset: (): void => {},
  restore: (): void => {},
  toggleFavorite: (): void => {},
};
const mockReorder = { dragPropsFor: () => ({}), draggingIndex: null, dragOverIndex: null };
const mockTrackLevels = { getLevel: (): null => null, subscribe: () => (): void => {} };

jest.mock('@signalsandsorcery/plugin-sdk', () => {
  const actual = jest.requireActual('@signalsandsorcery/plugin-sdk') as Record<string, unknown>;
  const R = jest.requireActual('react') as typeof import('react');
  const row = (): React.ReactElement => R.createElement('div', { 'data-testid': 'track-row' });
  const nothing = (): null => null;
  return {
    ...actual,
    usePanelBus: () => mockPanelBus,
    useSoundHistory: () => mockSoundHistory,
    useTrackReorder: () => mockReorder,
    useTrackLevels: () => mockTrackLevels,
    useAnySolo: () => false,
    useSceneState: <T,>(_sceneId: string | null, initial: T) => {
      const [value, setValue] = R.useState<T>(initial);
      const setForScene = R.useCallback((_scene: string, next: T | ((prev: T) => T)) => setValue(next), []);
      return [value, setValue, setForScene];
    },
    TrackRow: row,
    PanelMasterStrip: nothing,
    SorceryProgressBar: nothing,
    ImportTrackModal: nothing,
    CrossfadeTrackRow: nothing,
    FadeTrackRow: nothing,
    TransitionDesigner: nothing,
    SamplePackCTACard: nothing,
  };
});

import { DrumGeneratorPanel } from '../DrumGeneratorPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------------------
// Mock host: explicit answers for the load and add paths; any other method is
// a no-op (a subscription hands back an unsubscribe, the rest resolve).
// ---------------------------------------------------------------------------

function handle(id: string): PluginTrackHandle {
  return { id, name: `drum-${id}`, dbId: `db-${id}` } as PluginTrackHandle;
}

type HostFns = Record<string, jest.Mock<AnyFn>>;

function makeHost(overrides: Record<string, AnyFn> = {}): { host: PluginHost; fns: HostFns } {
  const defaults: Record<string, AnyFn> = {
    // Stock pack installed and current, so the normal panel (with Add Track) renders.
    isSamplePackCurrent: async () => true,
    getSamplePackRoot: async () => '/packs/drums',
    getUserSampleRoots: async () => [],
    getSamplePackInfo: async () => null,
    listAudioFiles: async () => [],
    getAvailableInstruments: async () => [],
    // Track load.
    adoptSceneTracks: async () => undefined,
    getPluginTracks: async () => [handle('t1')],
    getAllSceneData: async () => ({}),
    getTrackInfo: async (id: string) => ({
      id, name: `drum-${id}`, muted: false, soloed: false, volume: 0.75, pan: 0, hasMidi: false,
    }),
    // Add Track.
    createTrack: async () => handle('t2'),
    showToast: () => undefined,
  };
  const fns: HostFns = {};
  for (const [name, impl] of Object.entries({ ...defaults, ...overrides })) {
    fns[name] = jest.fn<AnyFn>(impl);
  }
  const host = new Proxy(fns, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then' || prop === 'toJSON' || prop.startsWith('$$')) {
        return undefined;
      }
      if (!(prop in target)) {
        // Memoised, so a method keeps one identity across renders.
        target[prop] = /^on[A-Z]/.test(prop)
          ? jest.fn<AnyFn>(() => () => undefined)
          : jest.fn<AnyFn>(async () => undefined);
      }
      return target[prop];
    },
  }) as unknown as PluginHost;
  return { host, fns };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// Stable props: the panel's header effect lists sceneContext and
// onHeaderContent in its deps, so fresh objects per render would re-fire it.
const SCENE_CONTEXT = { hasContract: true, sceneType: 'normal' } as unknown as PluginUIProps['sceneContext'];

let container: HTMLDivElement;
let headerContainer: HTMLDivElement;
let root: Root;
let headerRoot: Root;
let header: React.ReactNode = null;
const onHeaderContent = (node: React.ReactNode | null): void => { header = node; };

/** Let pending promise chains, and the React commits they cause, settle. */
async function settle(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderPanel(host: PluginHost, sceneId = 'scene-1', sceneContext = SCENE_CONTEXT): Promise<void> {
  await act(async () => {
    root.render(
      <DrumGeneratorPanel
        host={host}
        activeSceneId={sceneId}
        isAuthenticated
        isConnected
        onHeaderContent={onHeaderContent}
        sceneContext={sceneContext}
        isExpanded={false}
      />,
    );
  });
  await settle();
}

/** Render the panel's accordion-header content and click "Add Track". */
async function clickAddTrack(): Promise<void> {
  await act(async () => {
    headerRoot.render(<>{header}</>);
  });
  const button = headerContainer.querySelector('[data-testid="add-drum-track-button"]');
  expect(button).not.toBeNull();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

function rowCount(): number {
  return container.querySelectorAll('[data-testid="track-row"]').length;
}

let notify: jest.Mock<() => void>;

beforeEach(() => {
  jest.useRealTimers();
  header = null;
  notify = jest.fn<() => void>();
  mockPanelBus = { supported: false, bus: null, notifyTracksChanged: notify };
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  container = document.createElement('div');
  headerContainer = document.createElement('div');
  document.body.append(container, headerContainer);
  root = createRoot(container);
  headerRoot = createRoot(headerContainer);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    headerRoot.unmount();
  });
  container.remove();
  headerContainer.remove();
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------


const NO_CONTRACT = { hasContract: false, sceneType: 'normal' } as unknown as PluginUIProps['sceneContext'];

describe('DrumGeneratorPanel in a scene with no contract (#585)', () => {
  it('lists the scene\'s drum tracks under a notice instead of the placeholder', async () => {
    const { host } = makeHost();
    await renderPanel(host, 'scene-1', NO_CONTRACT);
    expect(rowCount()).toBe(1);
    expect(container.querySelector('[data-testid="no-contract-notice-drum"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="no-contract-placeholder-drum"]')).toBeNull();
  });

  it('shows the placeholder when the scene has no drum tracks', async () => {
    const { host } = makeHost({ getPluginTracks: async () => [] });
    await renderPanel(host, 'scene-1', NO_CONTRACT);
    expect(rowCount()).toBe(0);
    expect(container.querySelector('[data-testid="no-contract-placeholder-drum"]')).not.toBeNull();
  });

  it('shows no notice with a contract', async () => {
    const { host } = makeHost();
    await renderPanel(host);
    expect(rowCount()).toBe(1);
    expect(container.querySelector('[data-testid="no-contract-notice-drum"]')).toBeNull();
  });
});
