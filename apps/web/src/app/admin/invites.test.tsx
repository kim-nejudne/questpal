import type { AdminFamily } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InvitesBody } from './invites';

const families: AdminFamily[] = [
  { id: 'f1', name: 'ana', members: ['ana@example.com'] },
  { id: 'f2', name: 'bo', members: ['bo@example.com', 'dee@example.com'] },
];
const url = 'https://questpal.kimnejudne.dev/invite/abc';

describe('/admin parent invites', () => {
  it('lists each family with a second-parent invite button', () => {
    const html = renderToStaticMarkup(<InvitesBody families={families} made={null} />);
    expect(html).toContain('Invite a new family');
    expect(html).toContain('bo@example.com, dee@example.com');
    expect(html).toContain('aria-label="Invite second parent to ana@example.com’s family"');
    expect(html).not.toContain(url);
  });

  it('shows a fresh link once, saying whose family it joins and until when', () => {
    const html = renderToStaticMarkup(
      <InvitesBody
        families={families}
        made={{ url, expiresAt: '2026-12-12T12:00:00.000Z', familyId: 'f1' }}
      />,
    );
    expect(html).toContain(`value="${url}"`);
    expect(html).toContain('Second parent for ana@example.com');
    expect(html).toContain('Copy link');
  });

  it('says so when there are no families yet', () => {
    const html = renderToStaticMarkup(
      <InvitesBody
        families={[]}
        made={{ url, expiresAt: '2026-12-12T12:00:00.000Z', familyId: null }}
      />,
    );
    expect(html).toContain('No families yet.');
    expect(html).toContain('New family');
  });
});
