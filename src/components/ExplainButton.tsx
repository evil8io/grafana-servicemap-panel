import React from 'react';
import { createAssistantContextItem, useAssistant } from '@grafana/assistant';
import { IconButton } from '@grafana/ui';
import { Source } from '../data/api';
import { Question } from '../model/explain';

interface Props {
  tooltip: string;
  sources: Array<Source | undefined>;
  ask: () => Question;
}

/** Opens the Grafana Assistant with a question. The user reads the question and the context before they send it. */
export function ExplainButton({ tooltip, sources, ask }: Props) {
  const { isAvailable, openAssistant } = useAssistant();
  if (!isAvailable || !openAssistant) {
    return null;
  }
  return (
    <IconButton
      name="ai-sparkle"
      size="lg"
      tooltip={tooltip}
      onClick={() => {
        const { title, prompt, data } = ask();
        openAssistant({
          origin: 'evil8io-servicemap-panel/explain',
          prompt,
          autoSend: false,
          context: [
            createAssistantContextItem('structured', { title, icon: 'gf-service-account', data }),
            ...sources.flatMap((s) => (s ? [createAssistantContextItem('datasource', { datasourceUid: s.uid })] : [])),
          ],
        });
      }}
    />
  );
}
