<script lang="ts">
  import { toasts, dismiss } from './toast';
</script>

{#if $toasts.length > 0}
  <div class="toast-host" aria-live="polite" aria-atomic="false">
    {#each $toasts as t (t.id)}
      <div class="toast glass-solid" class:toast-error={t.type === 'error'} role="status">
        <span class="toast-msg">{t.message}</span>
        <button
          class="toast-close"
          onclick={() => dismiss(t.id)}
          aria-label="Dismiss"
        >&#x2715;</button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .toast-host {
    position: fixed;
    bottom: calc(var(--player-height, 4.5rem) + 0.75rem);
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.4rem;
    z-index: 50;
    pointer-events: none;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.5rem 1rem;
    border-radius: 9999px;
    font-size: 0.9rem;
    pointer-events: auto;
    max-width: min(90vw, 28rem);
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.4);
  }

  .toast-error {
    border-color: var(--danger, #e05555);
    color: var(--danger, #e05555);
  }

  .toast-msg {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .toast-close {
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    padding: 0 0.1rem;
    font-size: 0.75rem;
    opacity: 0.7;
    flex-shrink: 0;
  }

  .toast-close:hover {
    opacity: 1;
  }

  @media (max-width: 640px) {
    .toast-host {
      bottom: calc(var(--tabbar-height, 3.75rem) + var(--player-height, 4.5rem) + 0.5rem);
    }
  }
</style>
