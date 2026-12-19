<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** Short card title (e.g. "Not enough money for a train"). */
    title: string;
    /** Price/balance line under the title. */
    body: string;
    /** Optional trailing action (the line card's disabled Deploy). */
    action?: Snippet;
    /** id placed on the body so a control can aria-describedby it. */
    descriptionId?: string;
  }

  let { title, body, action, descriptionId }: Props = $props();
</script>

<div class="shortfall-card" data-testid="shortfall-card">
  <p class="shortfall-card-title">{title}</p>
  <p class="shortfall-card-body" id={descriptionId}>{body}</p>
  {#if action !== undefined}
    <div class="shortfall-card-action">{@render action()}</div>
  {/if}
</div>
