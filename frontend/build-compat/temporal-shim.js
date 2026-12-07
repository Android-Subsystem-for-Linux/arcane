// Lightweight Date/Number-based Temporal shim for Chromium 58-66 where native BigInt is absent.
// Covers every Temporal API used by Arcane without requiring BigInt.

function pad2(n) {
	return n < 10 ? '0' + n : String(n);
}

function pad3(n) {
	return n < 10 ? '00' + n : n < 100 ? '0' + n : String(n);
}

function pad4(n) {
	if (n < 0) return '-' + pad4(-n);
	return n < 10 ? '000' + n : n < 100 ? '00' + n : n < 1000 ? '0' + n : String(n);
}

var MS_PER_DAY = 86400000;

function durationLikeToMs(input) {
	if (!input || typeof input !== 'object') return 0;
	var ms = 0;
	if (input.days) ms += Number(input.days) * MS_PER_DAY;
	if (input.hours) ms += Number(input.hours) * 3600000;
	if (input.minutes) ms += Number(input.minutes) * 60000;
	if (input.seconds) ms += Number(input.seconds) * 1000;
	if (input.milliseconds) ms += Number(input.milliseconds);
	if (input.microseconds) ms += Number(input.microseconds) / 1000;
	if (input.nanoseconds) ms += Number(input.nanoseconds) / 1e6;
	return ms;
}

function getZonedParts(epochMs, timeZone) {
	var date = new Date(epochMs);
	if (timeZone && typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
		try {
			var parts = new Intl.DateTimeFormat('en-US', {
				timeZone: timeZone,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				hour12: false
			}).formatToParts(date);
			var map = {};
			for (var i = 0; i < parts.length; i++) {
				map[parts[i].type] = Number(parts[i].value);
			}
			return {
				year: map.year,
				month: map.month,
				day: map.day,
				hour: map.hour === 24 ? 0 : map.hour,
				minute: map.minute || 0,
				second: map.second || 0
			};
		} catch (_) {}
	}
	return {
		year: date.getFullYear(),
		month: date.getMonth() + 1,
		day: date.getDate(),
		hour: date.getHours(),
		minute: date.getMinutes(),
		second: date.getSeconds()
	};
}

function localTimeZoneId() {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	} catch (_) {
		return 'UTC';
	}
}

function zonedDateTimeToEpochMs(year, month, day, hour, minute, second, timeZone) {
	var utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
	if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') return utcGuess;
	var parts = getZonedParts(utcGuess, timeZone);
	var shownAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
	return utcGuess - (shownAsUtc - utcGuess);
}

class Duration {
	constructor(totalMs, days) {
		this._totalMs = totalMs;
		this.days = days !== undefined ? days : Math.trunc(totalMs / MS_PER_DAY);
	}

	static from(input) {
		if (input instanceof Duration) return new Duration(input._totalMs, input.days);
		return new Duration(durationLikeToMs(input));
	}

	total(unitOrOptions) {
		var unit = typeof unitOrOptions === 'string' ? unitOrOptions : unitOrOptions && unitOrOptions.unit;
		switch (unit) {
			case 'nanosecond':
			case 'nanoseconds':
				return this._totalMs * 1e6;
			case 'microsecond':
			case 'microseconds':
				return this._totalMs * 1000;
			case 'millisecond':
			case 'milliseconds':
				return this._totalMs;
			case 'second':
			case 'seconds':
				return this._totalMs / 1000;
			case 'minute':
			case 'minutes':
				return this._totalMs / 60000;
			case 'hour':
			case 'hours':
				return this._totalMs / 3600000;
			case 'day':
			case 'days':
				return this._totalMs / MS_PER_DAY;
			default:
				throw new RangeError('Unsupported Temporal.Duration unit: ' + unit);
		}
	}
}

class PlainDate {
	constructor(year, month, day) {
		this.year = Math.trunc(Number(year));
		this.month = Math.trunc(Number(month));
		this.day = Math.trunc(Number(day));
	}

	static from(input) {
		if (input instanceof PlainDate) return new PlainDate(input.year, input.month, input.day);
		if (typeof input === 'string') {
			var match = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
			if (!match) throw new RangeError('Invalid PlainDate string: ' + input);
			return new PlainDate(Number(match[1]), Number(match[2]), Number(match[3]));
		}
		if (input && typeof input === 'object') {
			return new PlainDate(input.year, input.month, input.day);
		}
		throw new TypeError('Invalid PlainDate input');
	}

	subtract(dur) {
		var days = dur && dur.days ? Number(dur.days) : 0;
		var d = new Date(Date.UTC(this.year, this.month - 1, this.day - days));
		return new PlainDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
	}

	add(dur) {
		var days = dur && dur.days ? Number(dur.days) : 0;
		var d = new Date(Date.UTC(this.year, this.month - 1, this.day + days));
		return new PlainDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
	}

	until(other) {
		var target = PlainDate.from(other);
		var a = Date.UTC(this.year, this.month - 1, this.day);
		var b = Date.UTC(target.year, target.month - 1, target.day);
		var days = Math.round((b - a) / MS_PER_DAY);
		return new Duration(days * MS_PER_DAY, days);
	}

	toZonedDateTime(opts) {
		var timeZone = typeof opts === 'string' ? opts : (opts && opts.timeZone) || localTimeZoneId();
		var plainTime = opts && typeof opts === 'object' ? opts.plainTime : null;
		var hour = 0;
		var minute = 0;
		var second = 0;
		if (typeof plainTime === 'string') {
			var parts = plainTime.split(':');
			hour = Number(parts[0] || 0);
			minute = Number(parts[1] || 0);
			second = Number(parts[2] || 0);
		}
		var epochMs = zonedDateTimeToEpochMs(this.year, this.month, this.day, hour, minute, second, timeZone);
		return new ZonedDateTime(epochMs, timeZone);
	}

	toString() {
		return pad4(this.year) + '-' + pad2(this.month) + '-' + pad2(this.day);
	}

	toLocaleString(locales, options) {
		var date = new Date(this.year, this.month - 1, this.day, 12, 0, 0);
		if (options && options.dateStyle) {
			try {
				return new Intl.DateTimeFormat(locales, options).format(date);
			} catch (_) {
				var monthStyle = options.dateStyle === 'short' ? 'numeric' : options.dateStyle === 'medium' ? 'short' : 'long';
				return new Intl.DateTimeFormat(locales, { year: 'numeric', month: monthStyle, day: 'numeric' }).format(date);
			}
		}
		return new Intl.DateTimeFormat(locales, options).format(date);
	}
}

class ZonedDateTime {
	constructor(epochMs, timeZone) {
		this._epochMs = epochMs;
		this.timeZoneId = timeZone || localTimeZoneId();
		var parts = getZonedParts(epochMs, this.timeZoneId);
		this.year = parts.year;
		this.month = parts.month;
		this.day = parts.day;
		this.hour = parts.hour;
		this.minute = parts.minute;
		this.second = parts.second;
	}

	toPlainDate() {
		return new PlainDate(this.year, this.month, this.day);
	}

	toInstant() {
		return new Instant(this._epochMs);
	}
}

class Instant {
	constructor(epochMs) {
		var ms = Math.trunc(Number(epochMs));
		if (!Number.isFinite(ms)) throw new RangeError('Invalid Instant epochMilliseconds');
		this.epochMilliseconds = ms;
		this.epochNanoseconds = ms * 1e6;
	}

	static from(input) {
		if (input instanceof Instant) return new Instant(input.epochMilliseconds);
		if (typeof input !== 'string') throw new TypeError('Invalid Instant input');
		var trimmed = input.trim();
		// Temporal.Instant.from requires an explicit UTC designator or numeric offset.
		if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
			throw new RangeError('Temporal.Instant.from requires a UTC offset: ' + input);
		}
		// Truncate fractional seconds beyond milliseconds so Chrome 58 Date.parse accepts RFC3339 nanos.
		var normalized = trimmed.replace(/(\.\d{3})\d+/, '$1');
		var ms = Date.parse(normalized);
		if (Number.isNaN(ms)) throw new RangeError('Invalid Instant string: ' + input);
		return new Instant(ms);
	}

	static fromEpochMilliseconds(ms) {
		return new Instant(ms);
	}

	static compare(a, b) {
		var left = Instant.from(a).epochMilliseconds;
		var right = Instant.from(b).epochMilliseconds;
		return left < right ? -1 : left > right ? 1 : 0;
	}

	until(other) {
		var target = other instanceof Instant ? other : Instant.from(other);
		return new Duration(target.epochMilliseconds - this.epochMilliseconds);
	}

	since(other) {
		var target = other instanceof Instant ? other : Instant.from(other);
		return new Duration(this.epochMilliseconds - target.epochMilliseconds);
	}

	add(dur) {
		return new Instant(this.epochMilliseconds + durationLikeToMs(dur));
	}

	subtract(dur) {
		return new Instant(this.epochMilliseconds - durationLikeToMs(dur));
	}

	toZonedDateTimeISO(timeZone) {
		return new ZonedDateTime(this.epochMilliseconds, timeZone || localTimeZoneId());
	}

	toString(options) {
		var d = new Date(this.epochMilliseconds);
		var base =
			pad4(d.getUTCFullYear()) +
			'-' +
			pad2(d.getUTCMonth() + 1) +
			'-' +
			pad2(d.getUTCDate()) +
			'T' +
			pad2(d.getUTCHours()) +
			':' +
			pad2(d.getUTCMinutes()) +
			':' +
			pad2(d.getUTCSeconds());
		var ms = d.getUTCMilliseconds();
		if (options && options.smallestUnit === 'millisecond') {
			return base + '.' + pad3(ms) + 'Z';
		}
		return ms ? base + '.' + pad3(ms).replace(/0+$/, '') + 'Z' : base + 'Z';
	}
}

export function installTemporalShim() {
	if (typeof globalThis.Temporal !== 'undefined' || typeof BigInt === 'function') return;
	globalThis.Temporal = {
		Instant: Instant,
		Duration: Duration,
		PlainDate: PlainDate,
		ZonedDateTime: ZonedDateTime,
		Now: {
			instant: function () {
				return new Instant(Date.now());
			},
			zonedDateTimeISO: function (timeZone) {
				return new ZonedDateTime(Date.now(), timeZone || localTimeZoneId());
			},
			plainDateISO: function (timeZone) {
				return new ZonedDateTime(Date.now(), timeZone || localTimeZoneId()).toPlainDate();
			},
			timeZoneId: localTimeZoneId
		}
	};
}
