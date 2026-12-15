<script lang="ts">
  interface Props {
    title: string;
    detail: string;
  }

  let { title, detail }: Props = $props();
</script>

<!-- Named card for the city that failed to open this session; the row keeps
     a "Can't open" badge and Delete stays its only action. Copy comes from
     cityLoadFailureCopy, which never exposes raw diagnostics. -->
<div class="city-load-failure" role="alert" data-testid="city-load-failure">
  <span class="city-load-failure-icon" aria-hidden="true">!</span>
  <div class="city-load-failure-body">
    <strong class="city-load-failure-title">{title}</strong>
    <span class="city-load-failure-detail">{detail}</span>
  </div>
</div>
