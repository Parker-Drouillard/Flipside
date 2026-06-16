<script lang="ts">
  import Player from '$lib/player/Player.svelte';
  import ContinueListening from '$lib/player/ContinueListening.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import Toast from '$lib/components/Toast.svelte';
  import WhatsNewModal from '$lib/components/WhatsNewModal.svelte';
  import { page } from '$app/state';
  import { afterNavigate } from '$app/navigation';
  import { onMount } from 'svelte';
  import { loadFavorites } from '$lib/stores/favorites';

  let { data, children } = $props();

  // Seed the app-wide liked-songs state once so hearts render correctly everywhere.
  onMount(() => { loadFavorites(); });

  const appVersion = __APP_VERSION__;
  let accountMenuOpen = $state(false);
  let feedbackEnabled = $derived(data.feedbackEnabled);
  let crossfadeSeconds = $derived(data.crossfadeSeconds ?? 0);
  let streamQuality = $derived(data.streamQuality ?? 'high');

  function toggleAccountMenu() {
    accountMenuOpen = !accountMenuOpen;
  }

  function closeAccountMenu() {
    accountMenuOpen = false;
  }

  afterNavigate(() => closeAccountMenu());

  function onAccountKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') closeAccountMenu();
  }

  function onOverlayClick(e: MouseEvent) {
    if ((e.target as HTMLElement).classList.contains('account-overlay')) {
      closeAccountMenu();
    }
  }

  function isActive(path: string) {
    if (path === '/') return page.url.pathname === '/';
    return page.url.pathname.startsWith(path);
  }

  // Mobile back affordance: hidden at the Home stack root. Uses the browser
  // history stack so SvelteKit's default scroll restoration applies on the way
  // back. (Desktop has the top nav and is unaffected — this control is CSS-hidden
  // above the mobile breakpoint.)
  let atRoot = $derived(page.url.pathname === '/');
  function goBack() {
    if (typeof history !== 'undefined') history.back();
  }
</script>

<svelte:window onkeydown={onAccountKeydown} />

<!-- Desktop top bar (hidden on mobile) -->
<nav class="top-nav glass">
  <a href="/" class="brand" aria-label="Home"><Icon name="note" size={22} /></a>
  <a href="/" class:active={isActive('/')} class="nav-link">
    <Icon name="home" size={16} /> Home
  </a>
  <a href="/library" class:active={isActive('/library')} class="nav-link">
    <Icon name="library" size={16} /> Library
  </a>
  <a href="/search" class:active={isActive('/search')} class="nav-link">
    <Icon name="search" size={16} /> Search
  </a>
  <span class="spacer"></span>
  <!-- Account button + dropdown -->
  <div class="account-wrap">
    <button
      class="btn account-btn"
      onclick={toggleAccountMenu}
      aria-expanded={accountMenuOpen}
      aria-haspopup="menu"
      aria-label="Account menu"
    >
      <Icon name="user" size={16} />
      <span class="username">{data.username}</span>
      <Icon name="chevron-down" size={14} />
    </button>
    {#if accountMenuOpen}
      <div class="account-dropdown glass-solid" role="menu">
        <div class="dropdown-header dim">{data.username}</div>
        <a href="/account/options" class="dropdown-item" onclick={closeAccountMenu} role="menuitem">Options</a>
        <a href="/account/devices" class="dropdown-item" onclick={closeAccountMenu} role="menuitem">Devices</a>
        <a href="/account/2fa" class="dropdown-item" onclick={closeAccountMenu} role="menuitem">Two-factor authentication</a>
        {#if data.role === 'admin'}
          <a href="/admin" class="dropdown-item" onclick={closeAccountMenu} role="menuitem">Admin</a>
        {/if}
        {#if feedbackEnabled}
          <a href="/feedback" class="dropdown-item" onclick={closeAccountMenu} role="menuitem">Send feedback</a>
        {/if}
        <form method="POST" action="/logout" class="dropdown-item-form">
          <button type="submit" class="dropdown-item dropdown-item-btn" role="menuitem" aria-label="Sign out">
            Sign out
          </button>
        </form>
        <a href="/releases" class="dropdown-version" onclick={closeAccountMenu} role="menuitem" title="Release notes">
          v{appVersion}
        </a>
      </div>
    {/if}
  </div>
</nav>

<!-- Click-outside overlay for account menu -->
{#if accountMenuOpen}
  <div class="account-overlay" onclick={onOverlayClick} aria-hidden="true"></div>
{/if}

<!-- Mobile back affordance (hidden on desktop and at the Home root) -->
{#if !atRoot}
  <button class="mobile-back glass" onclick={goBack} aria-label="Back">
    <span class="back-chevron"><Icon name="chevron-down" size={18} /></span>
  </button>
{/if}

<main>
  {@render children()}
</main>

<Player crossfade={crossfadeSeconds} {streamQuality} />
<ContinueListening />
<Toast />
<WhatsNewModal />

<!-- Mobile bottom tab bar (hidden on desktop) -->
<nav class="bottom-tabs glass" aria-label="Main navigation">
  <a href="/" class="tab-item" class:tab-active={isActive('/')} aria-label="Home">
    <Icon name="home" size={22} />
    <span class="tab-label">Home</span>
  </a>
  <a href="/library" class="tab-item" class:tab-active={isActive('/library')} aria-label="Library">
    <Icon name="library" size={22} />
    <span class="tab-label">Library</span>
  </a>
  <a href="/search" class="tab-item" class:tab-active={isActive('/search')} aria-label="Search">
    <Icon name="search" size={22} />
    <span class="tab-label">Search</span>
  </a>
  <button
    class="tab-item"
    class:tab-active={accountMenuOpen}
    onclick={toggleAccountMenu}
    aria-label="Account"
    aria-expanded={accountMenuOpen}
    aria-haspopup="menu"
  >
    <Icon name="user" size={22} />
    <span class="tab-label">Account</span>
  </button>
</nav>

<!-- Mobile account sheet -->
{#if accountMenuOpen}
  <div class="mobile-account-sheet glass-solid" role="dialog" aria-modal="true" aria-label="Account menu">
    <div class="sheet-handle"></div>
    <div class="sheet-username">{data.username}</div>
    <a href="/account/options" class="sheet-item" onclick={closeAccountMenu}>Options</a>
    <a href="/account/devices" class="sheet-item" onclick={closeAccountMenu}>Devices</a>
    <a href="/account/2fa" class="sheet-item" onclick={closeAccountMenu}>Two-factor authentication</a>
    {#if data.role === 'admin'}
      <a href="/admin" class="sheet-item" onclick={closeAccountMenu}>Admin</a>
    {/if}
    {#if feedbackEnabled}
      <a href="/feedback" class="sheet-item" onclick={closeAccountMenu}>Send feedback</a>
    {/if}
    <form method="POST" action="/logout" class="sheet-item-form">
      <button type="submit" class="sheet-item sheet-item-btn" aria-label="Sign out">
        Sign out
      </button>
    </form>
    <a href="/releases" class="sheet-version dim" onclick={closeAccountMenu} title="Release notes">
      v{appVersion}
    </a>
  </div>
  <div class="account-overlay" onclick={onOverlayClick} aria-hidden="true"></div>
{/if}

<style>
  /* ---- Desktop top nav ---- */
  .top-nav {
    position: sticky;
    top: 0.75rem;
    margin: 0.75rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.1rem;
    align-items: center;
    padding: 0.6rem 1rem;
    z-index: 20;
  }

  .top-nav .brand {
    color: var(--text);
    display: inline-flex;
    align-items: center;
  }

  .nav-link {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--text-dim);
    padding: 0.25rem 0;
  }

  .nav-link:hover { color: var(--accent); }
  .nav-link.active { color: var(--accent); }

  .spacer { flex: 1; }

  /* Account button */
  .account-wrap {
    position: relative;
    z-index: 16;
  }

  .account-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.35rem 0.75rem;
    font-size: 0.9rem;
  }

  .username {
    max-width: 12ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Account dropdown */
  .account-dropdown {
    position: absolute;
    top: calc(100% + 0.5rem);
    right: 0;
    min-width: 180px;
    padding: 0.5rem 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
  }

  .dropdown-header {
    padding: 0.5rem 1rem 0.4rem;
    font-size: 0.8rem;
    border-bottom: 1px solid var(--border);
    margin-bottom: 0.25rem;
  }

  .dropdown-item,
  .dropdown-item-btn {
    display: block;
    width: 100%;
    padding: 0.55rem 1rem;
    color: var(--text);
    font: inherit;
    font-size: 0.9rem;
    text-align: left;
    background: none;
    border: none;
    cursor: pointer;
    text-decoration: none;
  }

  .dropdown-item:hover,
  .dropdown-item-btn:hover {
    background: var(--surface-strong);
    color: var(--accent);
  }

  .dropdown-version {
    display: block;
    padding: 0.45rem 1rem 0.5rem;
    margin-top: 0.25rem;
    border-top: 1px solid var(--border);
    color: var(--text-dim);
    font-size: 0.78rem;
    text-decoration: none;
  }
  .dropdown-version:hover { color: var(--accent); }

  .dropdown-item-form {
    display: contents;
  }

  /* Overlay for click-outside */
  .account-overlay {
    position: fixed;
    inset: 0;
    z-index: 15;
  }

  /* Main content */
  main {
    padding: 0.5rem 1.25rem 7rem;
  }

  /* Mobile back button — hidden on desktop (desktop uses the top nav). */
  .mobile-back {
    display: none;
  }

  /* ---- Mobile bottom tabs (hidden on desktop) ---- */
  .bottom-tabs {
    display: none;
  }

  .mobile-account-sheet {
    display: none;
  }

  @media (max-width: 640px) {
    /* Hide desktop top nav on mobile */
    .top-nav {
      display: none;
    }

    /* Show the back button on mobile (top-left, above content). */
    .mobile-back {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      position: sticky;
      top: 0.5rem;
      margin: 0.5rem 0 0 0.25rem;
      width: 2.25rem;
      height: 2.25rem;
      padding: 0;
      border-radius: 50%;
      z-index: 12;
      color: var(--text);
    }

    /* Rotate the chevron-down icon to point left (back). */
    .back-chevron {
      display: inline-flex;
      transform: rotate(90deg);
    }

    /* Show bottom tabs on mobile */
    .bottom-tabs {
      display: flex;
      position: fixed;
      bottom: 0;
      left: 0;
      right: 0;
      height: var(--tabbar-height, 3.75rem);
      z-index: 10;
      border-radius: 0;
      border-left: none;
      border-right: none;
      border-bottom: none;
      padding: 0;
      margin: 0;
      justify-content: space-around;
      align-items: stretch;
    }

    .tab-item {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.2rem;
      flex: 1;
      color: var(--text-dim);
      padding: 0.4rem 0;
      background: none;
      border: none;
      font: inherit;
      cursor: pointer;
      text-decoration: none;
    }

    .tab-item:hover { color: var(--text); }
    .tab-active { color: var(--accent) !important; }

    .tab-label {
      font-size: 0.68rem;
      line-height: 1;
    }

    main {
      padding: 0.5rem 0.75rem calc(var(--tabbar-height, 3.75rem) + 5rem);
    }

    /* Mobile account sheet */
    .mobile-account-sheet {
      display: flex;
      flex-direction: column;
      position: fixed;
      bottom: var(--tabbar-height, 3.75rem);
      left: 0.5rem;
      right: 0.5rem;
      z-index: 20;
      padding: 1rem 0;
      border-radius: var(--radius) var(--radius) 0 0;
    }

    .sheet-handle {
      width: 2.5rem;
      height: 4px;
      background: var(--border);
      border-radius: 2px;
      margin: 0 auto 0.75rem;
    }

    .sheet-username {
      padding: 0.5rem 1.25rem 0.5rem;
      font-weight: 600;
      border-bottom: 1px solid var(--border);
      margin-bottom: 0.5rem;
    }

    .sheet-item,
    .sheet-item-btn {
      display: block;
      width: 100%;
      padding: 0.75rem 1.25rem;
      color: var(--text);
      font: inherit;
      font-size: 1rem;
      text-align: left;
      background: none;
      border: none;
      cursor: pointer;
      text-decoration: none;
    }

    .sheet-item:hover,
    .sheet-item-btn:hover {
      background: var(--surface-strong);
      color: var(--accent);
    }

    .sheet-item-form {
      display: contents;
    }

    .sheet-version {
      display: block;
      padding: 0.75rem 1.25rem 0.25rem;
      margin-top: 0.25rem;
      border-top: 1px solid var(--border);
      font-size: 0.8rem;
      text-align: center;
      text-decoration: none;
      color: var(--text-dim);
    }
  }
</style>
