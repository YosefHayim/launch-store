/** One step in a store that launch cannot do, so a person must do it by hand. */
export interface ManualBlocker {
  code: string;
  store: 'apple' | 'google';
  label: string;
  detail: string;
  url: string;
  /** Official documentation behind this blocker; `url` is where the user goes to resolve it. */
  source: string;
  /**
   * What launch sync leaves out while it sends the rest of the plan. item: only what this
   * blocker describes, which is not among the changes of the plan. area: every change of the
   * surface. When absent, launch sync sends nothing until the blocker is resolved.
   */
  leavesOut?: 'item' | 'area';
}
