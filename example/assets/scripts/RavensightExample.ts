// An example game script. Put RavensightComponent on a node in your first
// scene (fill in the ingest key in the Inspector), then call the client
// from any script.
import { _decorator, Component } from 'cc';
import { microsFromRevenue } from 'ravensight';
import { RavensightComponent } from '../ravensight/RavensightComponent';

const { ccclass } = _decorator;

@ccclass('RavensightExample')
export class RavensightExample extends Component {
  start() {
    const rs = RavensightComponent.client;
    if (!rs) return;

    rs.track('level_start', { rs_kind: 'level_start', level: 'forest_1' });

    // Remote config: reading the value is what counts as seeing an experiment.
    rs.fetchConfig().then(() => {
      const speed = rs.getConfig('run_speed', 5);
      console.log('run speed', speed);
    });
  }

  onPlayerDied(level: string) {
    RavensightComponent.client?.track('player_died', { rs_kind: 'death', level });
  }

  /** A mediation SDK's paid-impression callback: revenue is a double in major units. */
  onRewardedAdPaid(network: string, revenue: number, currency: string) {
    const micros = microsFromRevenue(revenue);
    if (micros) RavensightComponent.client?.trackAdRevenue(network, 'rewarded', 'level_end', micros, currency);
  }

  /** Wire this to your settings screen's analytics switch. */
  setAnalytics(on: boolean) {
    RavensightComponent.client?.setEnabled(on);
  }
}
