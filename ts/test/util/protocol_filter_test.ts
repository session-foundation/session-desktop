import { expect } from 'chai';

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
    const handler = createFileHandler({
      userDataPath: '/nonexistent/config/Session',
      installPath: '/nonexistent/opt/Session',
      isWindows: false,
    });

    function request(url: string) {
      let result: any = 'not called';
      handler({ url } as any, (arg?: any) => {
        result = arg;
      });
      return result;
    }

    it('serves a file inside the user data or the install directory', () => {
      expect(request('file:///nonexistent/config/Session/attachments/file?x=1#y')).to.deep.equal({
        path: '/nonexistent/config/Session/attachments/file',
      });
      expect(request('file:///nonexistent/opt/Session/resources/app.asar')).to.deep.equal({
        path: '/nonexistent/opt/Session/resources/app.asar',
      });
    });

    it('denies a file in a sibling directory whose name starts with the same characters', () => {
      expect(request('file:///nonexistent/config/Session-other/file')).to.be.undefined;
      expect(request('file:///nonexistent/opt/Session.old/resources/app.asar')).to.be.undefined;
    });

    it('denies a file outside both directories', () => {
      expect(request('file:///etc/passwd')).to.be.undefined;
      expect(request('file:///nonexistent/config/Session/../other/file')).to.be.undefined;
    });
  });
});
