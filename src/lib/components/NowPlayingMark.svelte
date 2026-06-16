<script lang="ts">
  import { player } from '$lib/player/store';

  let { id }: { id: string } = $props();

  const isPlaying = $derived($player.current?.id === id && $player.playing);
  const isCurrent = $derived($player.current?.id === id);
</script>

{#if isCurrent}
  <button
    class="now-playing-mark"
    class:paused={!isPlaying}
    onclick={() => player.setPlaying(!$player.playing)}
    aria-label={isPlaying ? 'Pause' : 'Resume'}
    title={isPlaying ? 'Pause' : 'Resume'}
  >
    <span class="bar bar1"></span>
    <span class="bar bar2"></span>
    <span class="bar bar3"></span>
  </button>
{/if}

<style>
  .now-playing-mark {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 16px;
    width: 16px;
    padding: 0;
    background: none;
    border: none;
    cursor: pointer;
    flex-shrink: 0;
  }

  .bar {
    display: block;
    width: 3px;
    background: var(--accent);
    border-radius: 1.5px;
    transform-origin: bottom;
    animation: equalizer 0.8s ease-in-out infinite alternate;
  }

  .bar1 { height: 60%; animation-delay: 0s; }
  .bar2 { height: 100%; animation-delay: 0.2s; }
  .bar3 { height: 75%; animation-delay: 0.1s; }

  .paused .bar {
    animation: none;
  }

  @keyframes equalizer {
    0%   { transform: scaleY(0.4); }
    100% { transform: scaleY(1); }
  }

  @media (prefers-reduced-motion: reduce) {
    .bar {
      animation: none;
    }
  }
</style>
