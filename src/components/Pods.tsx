import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, useStyles2, useTheme2 } from '@grafana/ui';
import { ContainerUse, isLimited, podsNote, containerLines } from '../model/pods';
import { PROBLEM_ICON, problemText } from './theme';
import { TraceSection, useOpenSection } from './TraceSearch';

const WARNING = 2;

/** The memory and the CPU of the pods. It is always mounted, so that it stays open when one refresh has no values. */
export function Pods({ containers }: { containers: ContainerUse[] }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const section = useOpenSection(containers.some(isLimited));
  if (!containers.length) {
    return null;
  }
  return (
    <TraceSection title="Pods" note={podsNote(containers)} search={section}>
      <div className={s.sub}>The pod with the highest value, in the last 5 minutes</div>
      {containers.map((x) => (
        <div key={x.container} className={s.container}>
          <div className={s.name}>{x.container}</div>
          {containerLines(x).map(({ name, text, high }) => (
            <div key={name} className={s.row}>
              <span className={s.sub}>{name}</span>
              <span className={s.value} style={high ? { color: problemText(theme, WARNING) } : undefined}>
                {high && <Icon name={PROBLEM_ICON[WARNING]} size="xs" />} {text}
              </span>
            </div>
          ))}
        </div>
      ))}
    </TraceSection>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  sub: css({ fontSize: 12, color: theme.colors.text.secondary }),
  container: css({ padding: '6px 0', borderBottom: `1px solid ${theme.colors.border.weak}`, fontSize: 12 }),
  name: css({ overflowWrap: 'anywhere' }),
  row: css({ display: 'flex', justifyContent: 'space-between', gap: theme.spacing(1), marginTop: 2 }),
  value: css({ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
});
