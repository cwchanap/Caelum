<script lang="ts">
  interface Props {
    title: string;
    detail: string;
    /** The failed city's name, rendered as its own ellipsized span inside
     *  the copy: a pathological unbroken name clamps to one line instead of
     *  pushing the "couldn't be opened" suffix and the Delete guidance out
     *  of the card's visible region. The row keeps the full name. */
    cityName: string;
  }

  let { title, detail, cityName }: Props = $props();

  // cityLoadFailureCopy wraps the name in fixed affixes; slicing them off
  // keeps the rendered text identical while CSS clamps only the name span.
  // The detail match anchors on the full trailing guidance sentence, not
  // the bare name: a name like "city" or "er" also appears inside the
  // "or open another city." boilerplate, and a bare lastIndexOf would
  // clamp the wrong occurrence. No match degrades to the plain strings.
  const titleSuffix = $derived(
    cityName.length > 0 && title.startsWith(cityName)
      ? title.slice(cityName.length)
      : null,
  );
  const detailSuffix = $derived(
    cityName.length > 0 ? `Delete ${cityName} or open another city.` : null,
  );
  const detailNameAt = $derived(
    detailSuffix !== null && detail.endsWith(detailSuffix)
      ? detail.length - detailSuffix.length + "Delete ".length
      : -1,
  );
  const detailBefore = $derived(
    detailNameAt >= 0 ? detail.slice(0, detailNameAt) : null,
  );
  const detailAfter = $derived(
    detailNameAt >= 0 ? detail.slice(detailNameAt + cityName.length) : null,
  );
</script>

<!-- Named card for the city that failed to open this session; the row keeps
     a "Can't open" badge and Delete stays its only action. Copy comes from
     cityLoadFailureCopy, which never exposes raw diagnostics. -->
<div class="city-load-failure" role="alert" data-testid="city-load-failure">
  <span class="city-load-failure-icon" aria-hidden="true">!</span>
  <div class="city-load-failure-body">
    <strong class="city-load-failure-title"
      >{#if titleSuffix === null}{title}{:else}<span
          class="city-load-failure-name"
          title={cityName}>{cityName}</span
        >{titleSuffix}{/if}</strong
    >
    <span class="city-load-failure-detail"
      >{#if detailBefore === null}{detail}{:else}{detailBefore}<span
          class="city-load-failure-name"
          title={cityName}>{cityName}</span
        >{detailAfter}{/if}</span
    >
  </div>
</div>
