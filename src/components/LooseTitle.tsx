import React, { memo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { useViewportStore } from '@xyflow/react';
import { isFar } from './Elements';

/** The title of the grid below the map. */
export const LooseTitle = memo(function LooseTitle() {
  const s = useStyles2(styles);
  const far = useViewportStore(isFar);
  return (
    <div className={s.title} style={far ? { fontSize: 18 } : undefined}>
      No relations on the map
    </div>
  );
});

const styles = (theme: GrafanaTheme2) => ({
  title: css({ fontSize: 12, fontWeight: 500, lineHeight: '24px', color: theme.colors.text.secondary }),
});
