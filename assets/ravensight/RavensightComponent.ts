// Ravensight for Cocos Creator: add this component to a node in your first
// scene. It starts the SDK once, keeps its node across scene loads and
// exposes the client to every other script as RavensightComponent.client.
//
// MIT licensed, part of ravensight-cocos.

import { _decorator, Component, director, game, Game, sys } from 'cc';
import { createRavensight, RavensightCocos } from './ravensight-cocos';

const { ccclass, property } = _decorator;

@ccclass('RavensightComponent')
export class RavensightComponent extends Component {
  /** The running SDK, or null before the component loads or without a key. */
  static instance: RavensightCocos | null = null;

  /**
   * The JavaScript SDK client: track, trackError, trackAd, getConfig and the
   * rest, and with `ravensight` 0.12.0 or newer identify, resetIdentity,
   * isIdentified and setCampaignLink (see the README).
   */
  static get client() {
    return RavensightComponent.instance ? RavensightComponent.instance.client : null;
  }

  @property({ tooltip: "Your game's publishable key (gt_live_ or gt_pub_). Empty means off." })
  ingestKey = '';

  @property({ tooltip: 'Sent on every session.' })
  gameVersion = '1.0.0';

  @property({ tooltip: 'opt_out: on until the player says no. opt_in: nothing until the player says yes.' })
  consent = 'opt_out';

  @property({ tooltip: 'Automatic error capture.' })
  captureErrors = true;

  @property({ tooltip: 'A short store label, such as itch or google_play.' })
  distribution = '';

  @property({ tooltip: 'Log SDK activity to the console.' })
  debug = false;

  private owns = false;

  onLoad() {
    if (RavensightComponent.instance) {
      // A second copy in a later scene: the first one keeps running.
      this.node.destroy();
      return;
    }
    director.addPersistRootNode(this.node);
    this.owns = true;
    RavensightComponent.instance = createRavensight(
      {
        ingestKey: this.ingestKey,
        gameVersion: this.gameVersion,
        consent: this.consent === 'opt_in' ? 'opt_in' : 'opt_out',
        captureErrors: this.captureErrors,
        distribution: this.distribution || null,
        debug: this.debug,
      },
      { sys, game, Game },
    );
  }

  onDestroy() {
    if (this.owns && RavensightComponent.instance) {
      void RavensightComponent.instance.dispose();
      RavensightComponent.instance = null;
    }
  }
}
