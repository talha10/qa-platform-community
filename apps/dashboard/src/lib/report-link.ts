export function auditReportHref(runId: string, artifactId?: string): string {
  const query = new URLSearchParams({ run: runId });
  if (artifactId) query.set('evidence', artifactId);
  return `/#runs?${query}`;
}
