/* eslint-disable import/no-extraneous-dependencies */
import { cleanup } from '@testing-library/react';
import { expect } from 'chai';
import { Provider } from 'react-redux';
import Sinon from 'sinon';

import { GroupMemberCount } from '../../components/conversation/header/ConversationHeaderTitle';
import { TestUtils } from '../test-utils';
import { findByDataTestId, renderComponent } from './renderComponent';

const groupPk = `03${'a'.repeat(64)}`;
const communityId = 'https://example.org/room';

function renderFor(convoId: string, convo: object, memberCount: number) {
  const members = Array.from({ length: memberCount }, (_, i) => ({
    pubkeyHex: `05${i.toString(16).padStart(64, '0')}`,
  }));
  const state = {
    conversations: {
      selectedConversation: convoId,
      conversationLookup: { [convoId]: { id: convoId, ...convo } },
    },
    groups: { members: { [convoId]: members }, infos: {} },
  };
  const store = { getState: () => state, subscribe: () => () => {}, dispatch: () => {} } as any;
  return renderComponent(
    <Provider store={store}>
      <GroupMemberCount />
    </Provider>
  );
}

describe('GroupMemberCount', () => {
  beforeEach(() => {
    TestUtils.stubWindowLog();
    TestUtils.stubI18n();
  });

  afterEach(() => {
    cleanup();
    Sinon.restore();
  });

  it('shows the number of members of a group', () => {
    const element = findByDataTestId(renderFor(groupPk, {}, 12), 'header-group-member-count');
    expect(element.textContent).to.equal('(12)');
    expect(element.getAttribute('aria-label')).to.equal('12 members');
  });

  it('shows nothing once kicked from the group', () => {
    const result = renderFor(groupPk, { isKickedFromGroup: true }, 12);
    expect(result.container.textContent).to.equal('');
  });

  it('shows nothing for a community, as it has no member list', () => {
    const result = renderFor(communityId, { isPublic: true }, 0);
    expect(result.container.textContent).to.equal('');
  });
});
