import { expect } from 'chai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Sinon from 'sinon';

import { start } from '../../../../node/config/base_config';

function failWith(code: string) {
  return Object.assign(new Error(code), { code });
}

describe('base config', () => {
  let folder: string;
  let configPath: string;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'base-config-'));
    configPath = path.join(folder, 'config.json');
  });

  afterEach(() => {
    Sinon.restore();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('saves when Windows refuses the rename for a moment', () => {
    const rename = fs.renameSync;
    const stub = Sinon.stub(fs, 'renameSync');
    stub.onCall(0).throws(failWith('EPERM'));
    stub.onCall(1).throws(failWith('EBUSY'));
    stub.callsFake(rename);

    start('test', configPath).set('key', 'value');

    expect(stub.callCount).to.eq(3);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).to.deep.eq({ key: 'value' });
  });

  it('gives up on a rename that keeps failing, or fails for another reason', () => {
    const stub = Sinon.stub(fs, 'renameSync').throws(failWith('EBUSY'));
    expect(() => start('test', configPath).set('key', 'value')).to.throw('EBUSY');
    expect(stub.callCount).to.eq(10);

    stub.resetHistory();
    stub.throws(failWith('ENOSPC'));
    expect(() => start('test', configPath).set('key', 'value')).to.throw('ENOSPC');
    expect(stub.callCount).to.eq(1);
  });
});
