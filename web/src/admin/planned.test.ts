import { describe, expect, it } from 'vitest';
import { plannedRows, type Planned } from './planned';

const live: Planned = {
  change: 'A live server so attendees can message each other.',
  source: 'form: notes',
  data_added: ['email addresses', 'messages'],
  kept_where: 'team_server',
  shared_with: [],
  covered_by_statement: 'no',
  evidence: [],
};

describe('planned beyond the prototype', () => {
  it('says "not checked" for reports from before the check existed', () => {
    expect(plannedRows(undefined)).toMatchObject([{ mark: 'none', result: expect.stringMatching(/^Not checked/) }]);
  });
  it('passes when nothing is planned', () => {
    expect(plannedRows([])).toMatchObject([{ mark: 'passed' }]);
  });
  it('warns when a plan adds personal data the statement does not cover', () => {
    const [r] = plannedRows([live]);
    expect(r.mark).toBe('warning');
    expect(r.result).toBe("A live server so attendees can message each other. Would add email addresses, messages kept on the team's server. The team's personal data statement does not mention this.");
    expect(r.source).toBe('form: notes');
  });
  it('passes a covered plan or one that adds no personal data', () => {
    expect(plannedRows([{ ...live, covered_by_statement: 'yes' }])[0].mark).toBe('passed');
    expect(plannedRows([{ ...live, data_added: [], kept_where: 'none', covered_by_statement: 'not_applicable' }])[0]).toMatchObject({ mark: 'passed', result: expect.stringMatching(/Adds no personal data\.$/) });
  });
});
