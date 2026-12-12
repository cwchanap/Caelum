<script lang="ts">
  interface Props {
    /** Day-end line derived by the shell from the stored closed-day record;
     *  null while no notice is armed. */
    message: string | null;
  }

  let { message }: Props = $props();

  // The shell message leads with the closed-day sentence; the mockup bolds
  // that lead and keeps the amounts regular. A message without the sentence
  // separator renders whole.
  const separator = $derived(message === null ? -1 : message.indexOf(". "));
  const lead = $derived(
    message === null || separator === -1
      ? message
      : message.slice(0, separator + 1),
  );
  const rest = $derived(
    message === null || separator === -1 ? "" : message.slice(separator + 1),
  );
</script>

<!--
  Day-end money-flow notice (HPA-985 D3): the last slot of the shared
  stage-local notification stack, below ActionFeedback and the draft-blocked
  hint. Pointer-transparent like the draft hint — there is nothing to
  interact with and the map keeps every click. A dedicated polite live region
  stays mounted permanently so screen readers observe a stable announcement
  container before the notice text changes.
-->
<aside class="day-end-notice-slot" data-testid="day-end-notice-slot">
  <div
    class="sr-only"
    role="status"
    aria-live="polite"
    data-testid="day-end-notice-announce"
  >
    {message ?? ""}
  </div>
  {#if message !== null && lead !== null}
    <div class="card day-end-notice" data-testid="day-end-notice">
      <svg
        class="day-end-notice-icon"
        data-testid="day-end-notice-icon"
        aria-hidden="true"
        viewBox="0 0 24 24"
      >
        <circle cx="8" cy="8" r="6" />
        <path d="M18.09 10.37A6 6 0 1 1 10.34 18" />
        <path d="M7 6h1v4M16.71 13.88l.7.71-2.82 2.82" />
      </svg>
      <span class="day-end-notice-message">
        <b>{lead}</b>{rest}
      </span>
      <span class="day-end-notice-tag">day rollover</span>
    </div>
  {/if}
</aside>
