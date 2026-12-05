import type { AdminFamily, AdminInviteRow } from '@questpal/shared';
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

  it('lists sent invites with their state; only a waiting one offers Revoke', () => {
    const sent: AdminInviteRow[] = [
      { id: 'i3', family: { id: 'f1', members: ['ana@example.com'] }, createdAt: '2026-12-05T12:00:00.000Z', expiresAt: '2026-12-12T12:00:00.000Z', usedAt: null, status: 'pending' }, // prettier-ignore
      { id: 'i2', family: null, createdAt: '2026-11-20T12:00:00.000Z', expiresAt: '2026-11-27T12:00:00.000Z', usedAt: null, status: 'expired' }, // prettier-ignore
      { id: 'i1', family: null, createdAt: '2026-11-01T12:00:00.000Z', expiresAt: '2026-11-08T12:00:00.000Z', usedAt: '2026-11-02T12:00:00.000Z', status: 'used' }, // prettier-ignore
    ];
    const html = renderToStaticMarkup(<InvitesBody families={families} sent={sent} made={null} />);
    expect(html).toContain('Second parent for ana@example.com · Waiting');
    expect(html).toContain('New family · Expired');
    expect(html).toContain('New family · Used');
    expect(html.match(/>Revoke</g)).toHaveLength(1);
    expect(html).toMatch(
      /aria-label="Revoke the invite sent [^"]*: Second parent for ana@example.com"/,
    );
    expect(renderToStaticMarkup(<InvitesBody families={[]} sent={[]} made={null} />)).toContain(
      'No invites yet.',
    );
    expect(renderToStaticMarkup(<InvitesBody families={[]} made={null} />)).toContain('Loading…');
  });
});
