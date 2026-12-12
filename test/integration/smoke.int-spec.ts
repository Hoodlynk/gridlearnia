import { bootApp, TestApp } from './support/app';
import { seedSchool } from './support/seed';

describe('integration harness', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp('off');
  });
  afterAll(() => t.close());

  it('seeds a school with a row in every table it owns', async () => {
    const school = await seedSchool(t.prisma, 'S');
    expect(school.rows.size).toBeGreaterThan(40);
    const token = await t.tokenFor(school.adminId, school.tenantId);
    const me = await t.request('GET', '/api/v1/auth/me', token);
    expect(me.status).toBe(200);
    expect(me.json().data.tenant.id).toBe(school.tenantId);
    expect(t.routes.length).toBeGreaterThan(50);
  });
});
