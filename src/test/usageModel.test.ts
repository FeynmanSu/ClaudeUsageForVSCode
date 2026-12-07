import * as assert from 'assert';

import {
	creditsConfigured,
	describeCredits,
	formatDollars,
	hasWindowData,
	formatMoney,
	hasUsageData,
	inBandError,
	isUsageBody,
	normalizeUsage,
} from '../usageModel';

// Shapes follow real responses of GET /api/organizations/{org}/usage (and the
// identical /api/oauth/usage) captured between July and October 2026; values
// are illustrative.

/** Personal plan: legacy windows plus limits[] mirroring them and adding a per-model row. */
const personalPlan = {
	five_hour: { utilization: 12, resets_at: '2026-10-15T04:49:59.617651+00:00', limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null },
	seven_day: { utilization: 56, resets_at: '2026-10-18T08:59:59.617668+00:00', limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null },
	seven_day_oauth_apps: null,
	seven_day_opus: null,
	seven_day_sonnet: null,
	seven_day_cowork: null,
	seven_day_omelette: null,
	cinder_cove: null,
	wattle_ember: null,
	iguana_necktie: null,
	extra_usage: {
		is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null, decimal_places: null,
		disabled_reason: null, user_disabled: true, spend_limit_reached: false, credits_ever_enabled: true, daily: null, weekly: null,
	},
	limits: [
		{ kind: 'session', group: 'session', percent: 12, severity: 'normal', resets_at: '2026-10-15T04:49:59.617651+00:00', scope: null, is_active: false },
		{ kind: 'weekly_all', group: 'weekly', percent: 56, severity: 'normal', resets_at: '2026-10-18T08:59:59.617668+00:00', scope: null, is_active: true },
		{ kind: 'weekly_scoped', group: 'weekly', percent: 0, severity: 'normal', resets_at: '2026-10-18T09:00:00+00:00', scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: false },
	],
	spend: {
		used: { amount_minor: 0, currency: 'USD', exponent: 2 }, limit: null, percent: 0, severity: 'normal', enabled: false,
		disabled_reason: null, cap: null, balance: null, auto_reload: null, disclaimer: 'Usage credits cover you when you hit your plan limits.',
		can_purchase_credits: false, can_toggle: false,
	},
	member_dashboard_available: false,
	seven_day_breakdown: null,
};

suite('usageModel', () => {
	suite('normalizeUsage', () => {
		test('personal plan: limits[] rows win, per-model row and headline kept, credits off by the user', () => {
			const s = normalizeUsage(personalPlan);
			assert.strictEqual(s.session?.percent, 12);
			assert.strictEqual(s.session?.source, 'limits');
			assert.strictEqual(s.session?.severity, 'normal');
			assert.strictEqual(s.weekly?.percent, 56);
			assert.strictEqual(s.headline?.kind, 'weekly_all');
			assert.deepStrictEqual(s.scoped.map(m => [m.label, m.percent]), [['Fable', 0]]);
			assert.strictEqual(s.credits?.state, 'off');
			assert.strictEqual(describeCredits(s.credits!), 'Off (you switched it off)');
			assert.deepStrictEqual(s.oneTimeCredits, []);
			assert.ok(hasUsageData(s));
		});

		test('November 2026 shape: new codename windows, pace / indicator and weekly_scoped_shares do not disturb parsing', () => {
			// Keys as the server sent them on 2026-11-16 (values illustrative); everything not listed was null.
			const body = {
				...personalPlan,
				five_hour: { ...personalPlan.five_hour, utilization: 6 },
				seven_day: { ...personalPlan.seven_day, utilization: 1 },
				tangelo: null, omelette_promotional: null, nimbus_quill: null, copper_kite: null, brass_thimble: null,
				harbor_lantern: null, promo_credits: null, amber_ladder: null, granite_teacup: null, amber_cistern: null,
				amber_cistern_offer: null, juniper_tide: null, cedar_ember: null, starry_waterfall: null, amber_gauge: null,
				pace: null,
				indicator: null,
				limits: [
					{ kind: 'session', group: 'session', percent: 6, severity: 'normal', resets_at: '2026-11-16T04:50:00.380421+00:00', scope: null, is_active: true },
					{ kind: 'weekly_all', group: 'weekly', percent: 1, severity: 'normal', resets_at: '2026-11-22T09:00:00.380440+00:00', scope: null, is_active: false },
					{ kind: 'weekly_scoped', group: 'weekly', percent: 0, severity: 'normal', resets_at: '2026-11-22T09:00:00+00:00', scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: false },
				],
				weekly_scoped_shares: [{ limit_index: 2, used_percent_of_weekly: 0, allowance_percent_of_weekly: 50 }],
			};
			assert.ok(isUsageBody(body));
			assert.strictEqual(inBandError(body), undefined);
			const s = normalizeUsage(body, Date.parse('2026-11-16T03:00:00Z'));
			assert.strictEqual(s.session?.percent, 6);
			assert.strictEqual(s.headline?.kind, 'session');
			assert.strictEqual(s.weekly?.percent, 1);
			assert.deepStrictEqual(s.scoped.map(m => [m.label, m.percent]), [['Fable', 0]]);
			assert.deepStrictEqual(s.other, []);
			assert.deepStrictEqual(s.oneTimeCredits, []);
			assert.strictEqual(describeCredits(s.credits!), 'Off (you switched it off)');
			assert.ok(hasWindowData(s));
		});

		test('severity and is_active from the server (verbatim 2026-07-18 rows)', () => {
			const s = normalizeUsage({
				five_hour: { utilization: 15.0, resets_at: '2026-07-19T03:39:59.570750+00:00' },
				seven_day: { utilization: 48.0, resets_at: '2026-07-23T14:59:59.570774+00:00' },
				limits: [
					{ kind: 'session', group: 'session', percent: 15, severity: 'normal', resets_at: '2026-07-19T03:39:59.570750+00:00', scope: null, is_active: false },
					{ kind: 'weekly_all', group: 'weekly', percent: 48, severity: 'normal', resets_at: '2026-07-23T14:59:59.570774+00:00', scope: null, is_active: false },
					{ kind: 'weekly_scoped', group: 'weekly', percent: 81, severity: 'warning', resets_at: '2026-07-23T14:59:59.571131+00:00', scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: true },
				],
				extra_usage: { is_enabled: true, monthly_limit: null, used_credits: 40843.0, utilization: null, currency: 'USD', decimal_places: 2, disabled_reason: null },
			});
			assert.strictEqual(s.headline?.label, 'Fable');
			assert.strictEqual(s.scoped[0].severity, 'warning');
			assert.strictEqual(s.credits?.state, 'on');
			assert.strictEqual(s.credits?.limitMinor, null);
			assert.strictEqual(describeCredits(s.credits!), 'Spent $408.43 (no limit)');
		});

		test('legacy-only body (before limits[] existed) still yields meters and per-model rows', () => {
			const s = normalizeUsage({
				five_hour: { utilization: 17.0, resets_at: '2026-02-08T18:59:59Z' },
				seven_day: { utilization: 30.0, resets_at: '2026-02-12T03:59:59Z' },
				seven_day_opus: null,
				seven_day_sonnet: { utilization: 1.0, resets_at: null },
				extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
			});
			assert.strictEqual(s.session?.source, 'legacy');
			assert.strictEqual(s.session?.percent, 17);
			assert.strictEqual(s.weekly?.percent, 30);
			assert.deepStrictEqual(s.scoped.map(m => [m.label, m.percent]), [['Sonnet', 1]]);
			assert.strictEqual(s.headline, undefined);
			assert.strictEqual(describeCredits(s.credits!), 'Not enabled');
		});

		test('usage-based Enterprise: no windows, the budget is the data', () => {
			const s = normalizeUsage({
				five_hour: null,
				seven_day: null,
				extra_usage: { is_enabled: true, monthly_limit: 50000, used_credits: 4631, utilization: 9.261999999999999, currency: 'USD', decimal_places: 2 },
				spend: {
					used: { amount_minor: 4631, currency: 'USD', exponent: 2 }, limit: { amount_minor: 50000, currency: 'USD', exponent: 2 },
					percent: 9, severity: 'normal', enabled: true, disabled_reason: null,
				},
			});
			assert.strictEqual(s.session, undefined);
			assert.strictEqual(s.weekly, undefined);
			assert.strictEqual(s.credits?.state, 'on');
			assert.strictEqual(s.credits?.limitMinor, 50000);
			assert.strictEqual(describeCredits(s.credits!), '$46.31 / $500 (9%)');
			assert.ok(hasUsageData(s));
		});

		test('company account on the web endpoint: limits [] and a spend-only budget', () => {
			const s = normalizeUsage({
				five_hour: null, seven_day: null, seven_day_opus: null, seven_day_sonnet: null, seven_day_cowork: null,
				limits: [],
				extra_usage: { is_enabled: true, monthly_limit: 20000, used_credits: 15000, utilization: null, currency: 'USD', decimal_places: 2, spend_limit_reached: false, user_disabled: false },
				spend: {
					used: { amount_minor: 15000, currency: 'USD', exponent: 2 }, limit: { amount_minor: 20000, currency: 'USD', exponent: 2 },
					percent: 75, severity: 'warning', enabled: true, cap: { credits: { amount_minor: 20000, exponent: 2 }, money: null },
				},
			});
			assert.strictEqual(s.credits?.percent, 75);
			assert.strictEqual(s.credits?.severity, 'warning');
			assert.strictEqual(describeCredits(s.credits!), '$150 / $200 (75%)');
		});

		test('spend falls back when extra_usage is null', () => {
			const s = normalizeUsage({
				extra_usage: null,
				spend: { used: { amount_minor: 36794, currency: 'USD', exponent: 2 }, limit: { amount_minor: 320000, currency: 'USD', exponent: 2 }, percent: 11, severity: 'normal', enabled: true },
			});
			assert.strictEqual(s.credits?.usedMinor, 36794);
			assert.strictEqual(s.credits?.limitMinor, 320000);
			assert.strictEqual(describeCredits(s.credits!), '$367.94 / $3,200 (11%)');
		});

		test('free plan: everything null and no meters — not data', () => {
			const s = normalizeUsage({
				five_hour: null, seven_day: null, seven_day_sonnet: null, extra_usage: null, spend: null,
				limits: [], seven_day_breakdown: null, weekly_scoped_shares: null, member_dashboard_available: false,
			});
			assert.strictEqual(s.session, undefined);
			assert.strictEqual(s.credits, undefined);
			assert.ok(!hasUsageData(s));
		});

		test('seven_day_breakdown is a share list, not a window', () => {
			const s = normalizeUsage({
				five_hour: { utilization: 5, resets_at: '2026-10-02T04:00:00Z' },
				seven_day_breakdown: {
					as_of: '2026-10-02T01:00:00Z', window_started_at: '2026-09-28T09:00:00Z',
					rows: [{ key: 'claude_code', display_name: 'Claude Code', percent: 100 }],
				},
			});
			assert.deepStrictEqual(s.scoped, []);
			assert.deepStrictEqual(s.weeklyBreakdown, [{ label: 'Claude Code', percent: 100 }]);
		});

		test('dollar credit windows become one-time credits; plan windows with null dollars do not', () => {
			const s = normalizeUsage({
				five_hour: { utilization: 0, resets_at: null, limit_dollars: null, used_dollars: null, remaining_dollars: null },
				cinder_cove: { utilization: 39.52, resets_at: '2026-09-13T14:38:47Z', limit_dollars: 1000, used_dollars: 395.17, remaining_dollars: 604.83 },
				wattle_ember: { utilization: 10, resets_at: null, label: 'Launch credit', limit_dollars: 50, used_dollars: 5, remaining_dollars: 45 },
				omelette_promotional: { utilization: 0, resets_at: null, limit_dollars: null, used_dollars: null, remaining_dollars: null },
			}, Date.parse('2026-09-01T00:00:00Z'));
			assert.deepStrictEqual(s.oneTimeCredits.map(c => [c.label, c.usedDollars, c.limitDollars]), [
				['Claude Code and Cowork credit', 395.17, 1000],
				['Launch credit', 5, 50],
			]);
		});

		test('one-time credits: zero caps and expired credits are dropped, known credits count on a percent alone, locked ones are not data', () => {
			const now = Date.parse('2026-10-16T00:00:00Z');
			const s = normalizeUsage({
				tangelo: { utilization: 0, resets_at: null, limit_dollars: 0, used_dollars: 0 },
				cinder_cove: { utilization: 40, resets_at: '2026-09-13T14:38:47Z', limit_dollars: 1000, used_dollars: 400 },
				wattle_ember: { utilization: 30, resets_at: null, label: 'Launch credit', limit_dollars: null },
			}, now);
			assert.deepStrictEqual(s.oneTimeCredits.map(c => [c.label, c.percent, c.limitDollars]), [['Launch credit', 30, undefined]]);
			assert.ok(hasUsageData(s));

			const locked = normalizeUsage({
				iguana_necktie: { utilization: 0, resets_at: '2026-11-05T07:59:00+00:00', limit_dollars: 100, used_dollars: 0, locked_reason: 'not_started' },
			}, now);
			assert.strictEqual(locked.oneTimeCredits[0].locked, 'not_started');
			assert.ok(!hasUsageData(locked));
		});

		test('a redundant seven_day_sonnet (same as the week) is skipped; a different one is kept', () => {
			const same = normalizeUsage({
				seven_day: { utilization: 85, resets_at: '2026-10-20T00:00:00Z' },
				seven_day_sonnet: { utilization: 85, resets_at: '2026-10-20T00:00:00Z' },
			});
			assert.deepStrictEqual(same.scoped, []);
			const different = normalizeUsage({
				seven_day: { utilization: 85, resets_at: '2026-10-20T00:00:00Z' },
				seven_day_sonnet: { utilization: 40, resets_at: '2026-10-20T00:00:00Z' },
			});
			assert.deepStrictEqual(different.scoped.map(m => [m.label, m.percent]), [['Sonnet', 40]]);
		});

		test('legacy per-model windows are deduplicated by model family', () => {
			const s = normalizeUsage({
				seven_day_overage_included: { utilization: 40, resets_at: '2026-10-20T00:00:00Z' },
				seven_day_omelette: { utilization: 5, resets_at: '2026-10-20T00:00:00Z' },
				limits: [
					{ kind: 'weekly_scoped', group: 'weekly', percent: 40, resets_at: '2026-10-20T00:00:00Z', severity: 'normal', is_active: false, scope: { model: { display_name: 'Fable 5.1' } } },
					{ kind: 'weekly_scoped', group: 'weekly', percent: 5, resets_at: '2026-10-20T00:00:00Z', severity: 'normal', is_active: false, scope: { surface: { display_name: 'Design' } } },
				],
			});
			assert.deepStrictEqual(s.scoped.map(m => m.label), ['Fable 5.1', 'Design']);
		});

		test('a scoped session row is listed with the others, not taken as the 5-hour window', () => {
			const s = normalizeUsage({ limits: [
				{ kind: 'session', group: 'session', percent: 70, resets_at: null, severity: 'normal', is_active: true, scope: { surface: { display_name: 'Cowork' } } },
				{ kind: 'session', group: 'session', percent: 20, resets_at: null, severity: 'normal', is_active: false, scope: null },
			] });
			assert.strictEqual(s.session?.percent, 20);
			assert.deepStrictEqual(s.other.map(m => [m.label, m.percent]), [['5-hour (Cowork)', 70]]);
		});

		test('hasWindowData separates plan windows from budget-only data', () => {
			assert.ok(hasWindowData(normalizeUsage(personalPlan)));
			assert.ok(!hasWindowData(normalizeUsage({ five_hour: null, seven_day: null, extra_usage: { is_enabled: true, monthly_limit: 50000, used_credits: 4631 } })));
			assert.ok(!hasWindowData(normalizeUsage({ five_hour: { utilization: 0, resets_at: null } })));
		});

		test('spend rows, unknown kinds and surface scopes are kept, labelled from the server data', () => {
			const s = normalizeUsage({
				limits: [
					{ kind: 'spend', group: 'monthly', percent: 54, resets_at: '2026-11-01T00:00:00.000Z', severity: 'normal', is_active: true },
					{ kind: 'weekly_routines', group: 'weekly', percent: 30, resets_at: null, severity: 'WARNING', is_active: false, scope: { model: null, surface: { display_name: 'Routines' } } },
					{ kind: 'weekly_scoped', group: 'weekly', percent: 'n/a', resets_at: null, severity: 'normal', is_active: false },
				],
			});
			assert.deepStrictEqual(s.spend.map(m => [m.label, m.percent, m.isActive]), [['Monthly spend limit', 54, true]]);
			assert.deepStrictEqual(s.other.map(m => [m.label, m.severity]), [['Routines (weekly_routines)', 'warning']]);
			assert.deepStrictEqual(s.scoped, []);
			assert.strictEqual(s.headline?.kind, 'spend');
		});

		test('a legacy per-model window does not duplicate the same model from limits[]', () => {
			const s = normalizeUsage({
				seven_day_opus: { utilization: 40, resets_at: '2026-10-18T09:00:00Z' },
				limits: [{ kind: 'weekly_scoped', group: 'weekly', percent: 40, resets_at: '2026-10-18T09:00:00Z', severity: 'normal', is_active: false, scope: { model: { display_name: 'Opus' } } }],
			});
			assert.deepStrictEqual(s.scoped.map(m => [m.label, m.source]), [['Opus', 'limits']]);
		});

		test('tolerates non-object bodies and garbage rows', () => {
			assert.deepStrictEqual(normalizeUsage(null).scoped, []);
			assert.strictEqual(normalizeUsage([1, 2]).session, undefined);
			assert.strictEqual(normalizeUsage({ limits: 'nope', five_hour: 'x' }).session, undefined);
		});
	});

	suite('credits state', () => {
		test('a used-up budget is exhausted, not off', () => {
			const s = normalizeUsage({ extra_usage: { is_enabled: false, disabled_reason: 'out_of_credits', monthly_limit: 5000, used_credits: 5000, utilization: 100, currency: 'USD' } });
			assert.strictEqual(s.credits?.state, 'exhausted');
			assert.strictEqual(describeCredits(s.credits!), 'Credits used up · $50 / $50 (100%)');
		});

		test('a timed org disable without a reached cap is off, and not described as a reached cap', () => {
			const s = normalizeUsage({ extra_usage: { is_enabled: false, disabled_reason: 'org_level_disabled_until', spend_limit_reached: false, monthly_limit: 50000, used_credits: 1200 } });
			assert.strictEqual(s.credits?.state, 'off');
			assert.strictEqual(describeCredits(s.credits!), 'Not enabled (Paused by the organization)');
			assert.ok(creditsConfigured(s.credits!));
		});

		test('a reached cap is exhausted even without a disabled_reason', () => {
			const flagged = normalizeUsage({ extra_usage: { is_enabled: false, monthly_limit: 4000, used_credits: 5306, utilization: 132.65, disabled_reason: null, spend_limit_reached: true, currency: 'USD', decimal_places: 2 } });
			assert.strictEqual(flagged.credits?.state, 'exhausted');
			assert.strictEqual(describeCredits(flagged.credits!), 'Spend limit reached · $53.06 / $40 (132%)');

			const byAmount = normalizeUsage({ extra_usage: { is_enabled: false, monthly_limit: 50000, used_credits: 50000, disabled_reason: null } });
			assert.strictEqual(byAmount.credits?.state, 'exhausted');
		});

		test('a zero-limit seat is off, not exhausted', () => {
			const s = normalizeUsage({ extra_usage: { is_enabled: false, monthly_limit: 0, used_credits: 0, disabled_reason: 'member_zero_credit_limit' } });
			assert.strictEqual(s.credits?.state, 'off');
			assert.strictEqual(describeCredits(s.credits!), 'Not enabled (Your credit limit is 0)');
		});

		test('used-up credits without a cap do not also claim "no cap"', () => {
			const s = normalizeUsage({ extra_usage: { is_enabled: false, disabled_reason: 'out_of_credits', monthly_limit: null, used_credits: 12034, currency: 'USD', decimal_places: 2 } });
			assert.strictEqual(describeCredits(s.credits!), 'Credits used up · Spent $120.34');
		});

		test('credits that were never set up are not "configured"', () => {
			const s = normalizeUsage({ extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null } });
			assert.ok(!creditsConfigured(s.credits!));
		});

		test('spend past the cap is reported above 100%', () => {
			const s = normalizeUsage({ extra_usage: { is_enabled: true, monthly_limit: 4000, used_credits: 5306, utilization: null, currency: 'USD', decimal_places: 2 } });
			assert.strictEqual(Math.floor(s.credits!.percent!), 132);
			assert.strictEqual(describeCredits(s.credits!), '$53.06 / $40 (132%)');
		});
	});

	suite('response checks', () => {
		test('an in-band error envelope is not a usage body', () => {
			const body = { error: { type: 'rate_limit_error', message: 'Rate limited. Please try again later.' } };
			assert.ok(!isUsageBody(body));
			assert.strictEqual(inBandError(body), 'Rate limited. Please try again later.');
		});

		test('a body with only limits[] or only spend is a usage body', () => {
			assert.ok(isUsageBody({ limits: [] }));
			assert.ok(isUsageBody({ spend: null }));
			assert.ok(!isUsageBody({}));
			assert.strictEqual(inBandError({ five_hour: null }), undefined);
		});
	});

	suite('formatMoney', () => {
		test('minor units with symbols, dropping a zero fraction', () => {
			assert.strictEqual(formatMoney(4631, 'USD', 2), '$46.31');
			assert.strictEqual(formatMoney(50000, 'usd', 2), '$500');
			assert.strictEqual(formatMoney(32252, 'EUR', 2), '€322.52');
			assert.strictEqual(formatMoney(1200, 'JPY', 0), '¥1,200');
			assert.strictEqual(formatMoney(12000, 'TWD', 2), 'TWD 120');
			assert.strictEqual(formatDollars(395.17), '$395.17');
		});
	});
});
