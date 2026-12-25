export interface ProjectIdentity {
  id: string;
  name: string;
  created_at?: string;
  tags?: string[];
}

interface IdentityEnvironment {
  name: string;
  kind: string;
  base_url: string;
}

const FIXTURE_ORIGINS = new Set(['http://127.0.0.1:13100', 'http://localhost:13100']);

export function isFixtureProject(project: ProjectIdentity, environments: IdentityEnvironment[] = []): boolean {
  if (project.tags?.includes('fixture')) return true;
  return project.name === 'E2E Fixture Site' && environments.some((env) => {
    if (env.kind !== 'local') return false;
    try {
      return FIXTURE_ORIGINS.has(new URL(env.base_url).origin);
    } catch {
      return false;
    }
  });
}

export function projectOptionLabel(project: ProjectIdentity, environments: IdentityEnvironment[] = []): string {
  const added = project.created_at?.slice(0, 10);
  const environment = environments.length === 1
    ? `${environments[0].name} (${environments[0].kind})`
    : environments.length > 1 ? `${environments.length} environments` : null;
  return [project.name, project.id.slice(0, 8), added, environment, isFixtureProject(project, environments) && 'Fixture']
    .filter(Boolean)
    .join(' · ');
}
