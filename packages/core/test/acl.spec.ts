import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccessDeniedError,
  ACL_EVERYONE_ROLE,
  ACL_WILDCARD_FILE,
  type Entity,
  type Sandra,
  type SandraSession,
} from '../src/index.js';
import { makeSandra } from './helpers.js';

/**
 * Graph-native ACL:
 * - employee_file: granted to role `hr` (read) — alice has_role hr
 * - public_file:   granted to sandra_everyone (read)
 * - secret_file:   granted to nobody
 * - carol: wildcard read+write (admin)
 */
describe('ACL', () => {
  let sandra: Sandra;
  let alice: SandraSession;
  let bob: SandraSession;
  let carol: SandraSession;
  let secretEntity: Entity;
  let employeeEntity: Entity;

  beforeAll(async () => {
    sandra = await makeSandra();

    const keys = sandra.factory('api_key', 'keys_file');
    const aliceKey = await keys.createNew({ name: 'alice-key' });
    const bobKey = await keys.createNew({ name: 'bob-key' });
    const carolKey = await keys.createNew({ name: 'carol-key' });

    const employees = sandra.factory('employee', 'employee_file');
    employeeEntity = await employees.createNew({ name: 'Emp One', salary: '90000' });
    const empTwo = await employees.createNew({ name: 'Emp Two', salary: '70000' });
    await employeeEntity.setJoined('manages', empTwo);

    const notes = sandra.factory('note', 'public_file');
    await notes.createNew({ name: 'Welcome note' });

    const secrets = sandra.factory('secret', 'secret_file');
    secretEntity = await secrets.createNew({ name: 'Nuclear codes' });
    await employeeEntity.setJoined('knows_about', secretEntity);

    // grants
    await sandra.grantRole(aliceKey.conceptId, 'hr');
    await sandra.grant('hr', 'employee_file'); // read only
    await sandra.grant(ACL_EVERYONE_ROLE, 'public_file');
    await sandra.grant(carolKey.conceptId, ACL_WILDCARD_FILE, { write: true });

    alice = await sandra.as(aliceKey.conceptId);
    bob = await sandra.as(bobKey.conceptId);
    carol = await sandra.as(carolKey.conceptId);
  });
  afterAll(async () => {
    await sandra.close();
  });

  it('root stays unrestricted', async () => {
    expect((await sandra.ql('MATCH secret IN secret_file')).length).toBe(1);
  });

  it('role grant: alice reads employee_file through has_role hr', async () => {
    const result = await alice.ql('MATCH employee IN employee_file ORDER BY name');
    expect(result.entities.map((e) => e.get('name'))).toEqual(['Emp One', 'Emp Two']);
    expect(await alice.can('read', 'employee_file')).toBe(true);
    expect(await alice.can('write', 'employee_file')).toBe(false);
  });

  it('default-deny: bob sees nothing in employee_file, everyone sees public_file', async () => {
    expect((await bob.ql('MATCH employee IN employee_file')).length).toBe(0);
    expect((await bob.ql('MATCH note IN public_file')).length).toBe(1);
    expect((await alice.ql('MATCH note IN public_file')).length).toBe(1);
    expect(await bob.factory('employee', 'employee_file').count()).toBe(0);
  });

  it('wildcard: carol reads everything', async () => {
    expect((await carol.ql('MATCH secret IN secret_file')).length).toBe(1);
    expect((await carol.ql('MATCH employee IN employee_file')).length).toBe(2);
  });

  it('get by id behaves like not-found on hidden files', async () => {
    const bobSecrets = bob.factory('secret', 'secret_file');
    expect(await bobSecrets.get(secretEntity.id)).toBeNull();
    expect(await bobSecrets.getByConceptId(secretEntity.conceptId)).toBeNull();
    const carolSecrets = carol.factory('secret', 'secret_file');
    expect((await carolSecrets.get(secretEntity.id))?.get('name')).toBe('Nuclear codes');
  });

  it('read grant does not imply write', async () => {
    const factory = alice.factory('employee', 'employee_file');
    await expect(factory.createNew({ name: 'Intruder' })).rejects.toThrow(AccessDeniedError);
    const emp = (await factory.query().whereRef('name', '=', 'Emp One').first())!;
    await expect(emp.setRef('salary', '1')).rejects.toThrow(AccessDeniedError);
    await expect(emp.setStorage('hacked')).rejects.toThrow(AccessDeniedError);
    await expect(emp.delete()).rejects.toThrow(AccessDeniedError);

    // explicit write grant unlocks it
    await sandra.grant('hr', 'employee_file', { write: true });
    const alice2 = await sandra.as(alice.principalId);
    const emp2 = (await alice2.factory('employee', 'employee_file').query().whereRef('name', '=', 'Emp One').first())!;
    await emp2.setRef('salary', '95000');
    expect((await alice2.factory('employee', 'employee_file').get(emp2.id))?.get('salary')).toBe('95000');
  });

  it('sessions cannot self-grant (protected verbs are admin-only)', async () => {
    const alice2 = await sandra.as(alice.principalId);
    const emp = (await alice2.factory('employee', 'employee_file').query().whereRef('name', '=', 'Emp Two').first())!;
    await expect(emp.setBrother('sandra_allow_access', 'secret_file')).rejects.toThrow(AccessDeniedError);
    await expect(emp.setBrother('has_role', 'admin')).rejects.toThrow(AccessDeniedError);
    // ...but ordinary verbs are fine
    await emp.setBrother('likes', 'coffee');
    // admins may manage ACL through entities
    const carolEmp = (await carol.factory('employee', 'employee_file').query().whereRef('name', '=', 'Emp Two').first())!;
    await carolEmp.setBrother('has_role', 'auditor');
  });

  it('creating a brand-new file requires admin', async () => {
    const alice2 = await sandra.as(alice.principalId);
    await expect(alice2.factory('gadget', 'brand_new_file').createNew({ name: 'x' })).rejects.toThrow(
      AccessDeniedError,
    );
    await carol.factory('gadget', 'brand_new_file').createNew({ name: 'x' }); // admin OK
  });

  it('search is filtered to readable files', async () => {
    const rootHits = await sandra.search.entities('Nuclear');
    expect(rootHits).toHaveLength(1);
    expect(await bob.search.entities('Nuclear')).toHaveLength(0);
    expect(await alice.search.entities('Emp')).toHaveLength(2);
    expect(await bob.search.entities('Welcome')).toHaveLength(1); // public
  });

  it('graph traversal prunes hidden entities and hidden start nodes', async () => {
    // root: employee -> knows_about -> secret is reachable
    const rootWalk = await sandra.graph.traverse(employeeEntity.conceptId, { verb: 'knows_about' });
    expect(rootWalk.visitedCount).toBe(2);
    // alice: the secret node is pruned
    const aliceWalk = await alice.graph.traverse(employeeEntity.conceptId, { verb: 'knows_about' });
    expect(aliceWalk.visitedCount).toBe(1);
    // bob cannot even start from an employee
    const bobWalk = await bob.graph.traverse(employeeEntity.conceptId, { verb: 'knows_about' });
    expect(bobWalk.visitedCount).toBe(0);
  });

  it('joined() and brothers() hide targets in hidden files', async () => {
    const aliceEmp = (await alice.factory('employee', 'employee_file').query().whereRef('name', '=', 'Emp One').first())!;
    const joined = await aliceEmp.joined('knows_about');
    expect(joined).toHaveLength(0); // secret hidden
    const managed = await aliceEmp.joined('manages');
    expect(managed).toHaveLength(1); // same readable file

    const links = await aliceEmp.brothers();
    expect(links.every((l) => l.targetId !== secretEntity.conceptId)).toBe(true);
  });

  it('discoverFactories only lists readable files', async () => {
    const bobView = await bob.discoverFactories();
    expect(bobView.map((f) => f.file)).toEqual(['public_file']);
    const aliceView = await alice.discoverFactories();
    expect(aliceView.map((f) => f.file).sort()).toEqual(['employee_file', 'public_file']);
  });

  it('session guards: no close(), no grant()', async () => {
    // SandraSession does not expose raw stores at all — compile-time guarantee.
    // The scoped instance refuses close(); grant() is root-only.
    await expect(alice.scopedSandra.close()).rejects.toThrow(/root instance/);
    await expect(alice.scopedSandra.grant(1, 'x')).rejects.toThrow(/root-only/);
  });

  it('unknown principal throws', async () => {
    await expect(sandra.as('ghost_principal_xyz')).rejects.toThrow(/Unknown principal/);
  });
});
