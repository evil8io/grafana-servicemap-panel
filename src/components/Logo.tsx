import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconName, useStyles2 } from '@grafana/ui';
import { JAVA } from './java';
import {
  siAdyen,
  siAlibabacloud,
  siAnthropic,
  siApachecassandra,
  siApachecouchdb,
  siApachehbase,
  siApachekafka,
  siApachepulsar,
  siApachesolr,
  siAuth0,
  siClickhouse,
  siCloudflare,
  siCockroachlabs,
  siCouchbase,
  siCplusplus,
  siDatadog,
  siDigitalocean,
  siDotnet,
  siDuckdb,
  siElasticsearch,
  siElixir,
  siErlang,
  siEtcd,
  siGithub,
  siGitlab,
  siGo,
  siGooglecloud,
  siGrafana,
  siHetzner,
  siHubspot,
  siHuggingface,
  siInfluxdb,
  siJavascript,
  siKlarna,
  siKubernetes,
  siMariadb,
  siMinio,
  siMongodb,
  siMysql,
  siNatsdotio,
  siNeo4j,
  siNodedotjs,
  siOkta,
  siOpensearch,
  siOvh,
  siPaypal,
  siPhp,
  siPostgresql,
  siPython,
  siRabbitmq,
  siRedis,
  siRuby,
  siRust,
  siScaleway,
  siSentry,
  siShopify,
  siSnowflake,
  siSqlite,
  siStripe,
  siSupabase,
  siSwift,
  siTrino,
  siZendesk,
} from 'simple-icons';

interface Shape {
  title: string;
  path: string;
  viewBox?: string;
}

const ICONS = new Map<string, Shape>(
  [
    siAdyen,
    siAlibabacloud,
    siAnthropic,
    siApachecassandra,
    siApachecouchdb,
    siApachehbase,
    siApachekafka,
    siApachepulsar,
    siApachesolr,
    siAuth0,
    siClickhouse,
    siCloudflare,
    siCockroachlabs,
    siCouchbase,
    siCplusplus,
    siDatadog,
    siDigitalocean,
    siDotnet,
    siDuckdb,
    siElasticsearch,
    siElixir,
    siErlang,
    siEtcd,
    siGithub,
    siGitlab,
    siGo,
    siGooglecloud,
    siGrafana,
    siHetzner,
    siHubspot,
    siHuggingface,
    siInfluxdb,
    siJavascript,
    siKlarna,
    siKubernetes,
    siMariadb,
    siMinio,
    siMongodb,
    siMysql,
    siNatsdotio,
    siNeo4j,
    siNodedotjs,
    siOkta,
    siOpensearch,
    siOvh,
    siPaypal,
    siPhp,
    siPostgresql,
    siPython,
    siRabbitmq,
    siRedis,
    siRuby,
    siRust,
    siScaleway,
    siSentry,
    siShopify,
    siSnowflake,
    siSqlite,
    siStripe,
    siSupabase,
    siSwift,
    siTrino,
    siZendesk,
  ].map((icon) => [icon.slug, icon])
);
ICONS.set('java', JAVA);

/** A logo in the colour of the text, because red and orange show problems. Without a logo, shows the icon. */
export function Logo({ name, icon, size = 16 }: { name?: string; icon: IconName; size?: number }) {
  const s = useStyles2(styles);
  if (!name) {
    return <Icon name={icon} size={size > 18 ? 'lg' : size < 14 ? 'sm' : 'md'} />;
  }
  const logo = ICONS.get(name);
  return logo ? (
    <svg
      role="img"
      aria-label={logo.title}
      viewBox={logo.viewBox ?? '0 0 24 24'}
      width={size}
      height={size}
      className={s.logo}
    >
      <title>{logo.title}</title>
      <path d={logo.path} fill="currentColor" />
    </svg>
  ) : (
    <span className={s.text}>{name}</span>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  logo: css({ flexShrink: 0 }),
  text: css({
    flexShrink: 0,
    padding: '0 3px',
    border: '1px solid currentColor',
    borderRadius: theme.shape.radius.default,
    fontSize: 9,
    fontWeight: theme.typography.fontWeightBold,
    lineHeight: '13px',
  }),
});
