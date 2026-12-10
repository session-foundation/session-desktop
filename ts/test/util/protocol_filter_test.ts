import { expect } from 'chai';
import path from 'path';

import { createFileHandler, isPathInside } from '../../node/protocol_filter';

describe('protocol_filter', () => {
  describe('isPathInside', () => {
    it('accepts the directory itself and what is inside it', () => {
      expect(isPathInside('/config/Session', '/config/Session', false)).to.be.true;
      expect(isPathInside('/config/Session/', '/config/Session', false)).to.be.true;
      expect(isPathInside('/config/Session/attachments/file', '/config/Session', false)).to.be.true;
      expect(isPathInside('/config/Session/file', '/config/Session/', false)).to.be.true;
    });

    it('rejects a sibling directory whose name starts with the same characters', () => {
      expect(isPathInside('/config/Session-other/file', '/config/Session', false)).to.be.false;
      expect(isPathInside('/config/Sessions', '/config/Session', false)).to.be.false;
    });

    it('rejects what is outside the directory', () => {
      expect(isPathInside('/config', '/config/Session', false)).to.be.false;
      expect(isPathInside('/etc/passwd', '/config/Session', false)).to.be.false;
    });

    it('is case-sensitive when not on windows', () => {
      expect(isPathInside('/config/session/file', '/config/Session', false)).to.be.false;
    });

    it('uses backslashes and ignores the case on windows', () => {
      const directory = 'C:\\Users\\me\\AppData\\Roaming\\Session';

      expect(isPathInside('c:\\users\\me\\appdata\\roaming\\session\\file', directory, true)).to.be
        .true;
      expect(isPathInside(directory, `${directory}\\`, true)).to.be.true;
      expect(isPathInside(`${directory}-other\\file`, directory, true)).to.be.false;
    });
  });

  describe('createFileHandler', () => {
    // the handler normalizes paths with the conventions of the platform it runs on,
    // so the directories and the urls of these tests follow that platform too
    const isWindows = process.platform === 'win32';
    const root = isWindows ? 'C:\\nonexistent' : '/nonexistent';
    const userDataPath = path.join(root, 'config', 'Session');
    const installPath = path.join(root, 'opt', 'Session');

    const handler = createFileHandler({ userDataPath, installPath, isWindows });

    function fileUrl(...segments: Array<string>) {
      const target = [root, ...segments].join('/').replace(/\\/g, '/');
      return isWindows ? `file:///${target}` : `file://${target}`;
    }

    function request(url: string) {
      let result: any = 'not called';
      handler({ url } as any, (arg?: any) => {
        result = arg;
      });
      return result;
    }

    it('serves a file inside the user data or the install directory', () => {
      expect(request(`${fileUrl('config', 'Session', 'attachments', 'file')}?x=1#y`)).to.deep.equal(
        { path: path.join(userDataPath, 'attachments', 'file') }
      );
      expect(request(fileUrl('opt', 'Session', 'resources', 'app.asar'))).to.deep.equal({
        path: path.join(installPath, 'resources', 'app.asar'),
      });
    });

    it('denies a file in a sibling directory whose name starts with the same characters', () => {
      expect(request(fileUrl('config', 'Session-other', 'file'))).to.be.undefined;
      expect(request(fileUrl('opt', 'Session.old', 'resources', 'app.asar'))).to.be.undefined;
    });

    it('denies a file outside both directories', () => {
      expect(request(fileUrl('other', 'file'))).to.be.undefined;
      expect(request(fileUrl('config', 'Session', '..', 'other', 'file'))).to.be.undefined;
    });
  });
});
