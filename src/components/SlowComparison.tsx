import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { config } from '@grafana/runtime';
import { LinkButton, useStyles2 } from '@grafana/ui';
import { Source } from '../data/api';
import { useApp, useDifferences } from '../data/useDetails';
import { AttributeValue, attributeTitle, Difference } from '../model/compare';
import { measuredByCallers } from '../model/graph';
import { TRACES_APP, tracesDrilldownUrl } from '../model/links';
import { Attributes } from '../model/traceql';
import { Service } from '../types';

const percent = (share: number) => `${Math.round(100 * share)} %`;
const slowText = ({ slow, atLeast }: Difference) => (atLeast ? `At least ${Math.floor(100 * slow)} %` : percent(slow));
const otherText = ({ other, atMost }: Difference) => (atMost ? `at most ${Math.ceil(100 * other)} %` : percent(other));
const text = (x: AttributeValue) => `${attributeTitle(x.attribute)} = ${x.value}`;

/** What the slow calls have in common. Without TraceQL metrics in Tempo or with too few calls, there is nothing to show. */
export function SlowComparison({
  found: { value },
  period,
  service,
  traces,
  range,
  attributes,
}: {
  found: ReturnType<typeof useDifferences>;
  period: string;
  /** Undefined for a relation. */
  service?: Service;
  traces?: Source;
  range: TimeRange;
  attributes: Attributes;
}) {
  const s = useStyles2(styles);
  const rows = value?.rows;
  if (!rows) {
    return null;
  }
  return (
    <div className={s.part}>
      <div className={s.title}>What the slow calls have in common</div>
      <div className={s.sub}>Compared with all other calls of {period}</div>
      {rows.map((x) => (
        <div
          key={`${x.attribute} ${x.value}`}
          className={s.row}
          title={[text(x), ...(x.same.length ? ['', 'With the same shares:', ...x.same.map(text)] : [])].join('\n')}
        >
          <div className={s.value}>
            <span className={s.sub}>{attributeTitle(x.attribute)} =</span> {x.value}
          </div>
          <div className={s.sub}>
            {slowText(x)} of the slow calls, {otherText(x)} of the others
          </div>
        </div>
      ))}
      {!rows.length && <div className={s.none}>The slow calls do not clearly differ from the others.</div>}
      {traces && service && !measuredByCallers(service) && (
        <DrilldownLink
          href={tracesDrilldownUrl(
            config.appSubUrl ?? '',
            traces.uid,
            service,
            attributes,
            'duration',
            range.from.valueOf(),
            range.to.valueOf()
          )}
        />
      )}
    </div>
  );
}

function DrilldownLink({ href }: { href: string }) {
  const s = useStyles2(styles);
  return useApp(TRACES_APP) ? (
    <LinkButton
      className={s.link}
      size="sm"
      variant="secondary"
      icon="search"
      href={href}
      target="_blank"
      tooltip="Traces Drilldown selects the slow calls itself, so its values can differ"
    >
      Compare in Traces Drilldown
    </LinkButton>
  ) : null;
}

const styles = (theme: GrafanaTheme2) => ({
  part: css({ marginTop: theme.spacing(1.5) }),
  title: css({ fontSize: 12, fontWeight: 500 }),
  sub: css({ fontSize: 12, color: theme.colors.text.secondary }),
  row: css({ padding: '4px 0', borderBottom: `1px solid ${theme.colors.border.weak}`, fontSize: 12 }),
  value: css({
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
  }),
  none: css({ padding: '4px 0', fontSize: 12 }),
  link: css({ marginTop: theme.spacing(1) }),
});
