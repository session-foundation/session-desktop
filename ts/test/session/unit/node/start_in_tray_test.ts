// eslint-disable-next-line import/no-extraneous-dependencies
import { expect } from 'chai';
import { hasStartInTrayFlag, hasUseTrayIconFlag } from '../../../../node/start_in_tray';

describe('start in tray flags', () => {
  const electron = '/opt/Session/session-desktop';

  it('finds --start-in-tray wherever it is in the arguments', () => {
    expect(hasStartInTrayFlag([electron, '--start-in-tray'])).to.equal(true);
    expect(hasStartInTrayFlag([electron, '--no-sandbox', '--start-in-tray', '--foo'])).to.equal(
      true
    );
  });

  it('does not start hidden without the flag', () => {
    expect(hasStartInTrayFlag([electron])).to.equal(false);
    expect(hasStartInTrayFlag([])).to.equal(false);
    // the tray icon alone keeps the window shown at startup
    expect(hasStartInTrayFlag([electron, '--use-tray-icon'])).to.equal(false);
  });

  it('only matches the exact flag', () => {
    expect(hasStartInTrayFlag([electron, '--start-in-tray=1'])).to.equal(false);
    expect(hasStartInTrayFlag([electron, 'start-in-tray'])).to.equal(false);
    expect(hasStartInTrayFlag([electron, '--start-in-tray-not'])).to.equal(false);
  });

  it('uses the tray icon with either flag', () => {
    expect(hasUseTrayIconFlag([electron, '--use-tray-icon'])).to.equal(true);
    expect(hasUseTrayIconFlag([electron, '--start-in-tray'])).to.equal(true);
    expect(hasUseTrayIconFlag([electron])).to.equal(false);
  });
});
