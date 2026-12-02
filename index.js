'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const libQ = require('/volumio/node_modules/kew');

const ROOT = 'my-stations';
const STATIONS_FILE = path.join(__dirname, 'stations.json');
const IMAGES_DIR = path.join(__dirname, 'images');
const LOGO_EXTS = ['png', 'ico', 'svg', 'jpg', 'gif'];

module.exports = RadioLibrary;

function RadioLibrary(context) {
	this.context = context;
	this.commandRouter = context.coreCommand;
	this.logger = context.logger;
	this.config = {};
	try {
		fs.mkdirSync(IMAGES_DIR, { recursive: true });
	} catch (e) {}
}

RadioLibrary.prototype.onVolumioStart = function () {
	try {
		const f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
		this.config = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
	} catch (e) {
		this.config = {};
	}
	return libQ.resolve();
};

RadioLibrary.prototype.onStart = function () {
	this.commandRouter.volumioAddToBrowseSources(this.defineBrowseSources());
	return this.migrateSeed();
};

RadioLibrary.prototype.onStop = function () {
	try {
		this.commandRouter.volumioRemoveToBrowseSources(ROOT);
	} catch (e) {}
	return libQ.resolve();
};

RadioLibrary.prototype.getConfigurationFiles = function () {
	return ['config.json', 'UIConfig.json'];
};

// Свежий конфиг с диска: после «Сохранить» файл перезаписывается
RadioLibrary.prototype.readConfig = function () {
	try {
		const f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
		return JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
	} catch (e) {
		return {};
	}
};

// Стабильный id поля настроек для uri станции (без коллизий)
RadioLibrary.prototype.encodeId = function (uri) {
	return 'cat_' + crypto.createHash('md5').update(String(uri)).digest('hex');
};

// Из payload значение может прийти строкой или объектом {value, label}
RadioLibrary.prototype.plainValue = function (v) {
	if (v && typeof v === 'object' && v.value !== undefined) return v.value;
	return v;
};

RadioLibrary.prototype.toast = function (kind, msg) {
	try {
		this.commandRouter.pushToastMessage(kind, 'Мои радио', msg);
	} catch (e) {}
};

// Правильные окончания: 1 станция, 2 станции, 5 станций
RadioLibrary.prototype.stationWord = function (n) {
	const a = n % 10;
	const b = Math.floor((n % 100) / 10);
	if (a === 1 && b !== 1) return 'станция';
	if (a >= 2 && a <= 4 && b !== 1) return 'станции';
	return 'станций';
};

// Сравнение строк по алфавиту (русский, без учёта регистра)
RadioLibrary.prototype.cmpRu = function (a, b) {
	const x = String(a || '').toLowerCase();
	const y = String(b || '').toLowerCase();
	if (x === y) return 0;
	try {
		const r = x.localeCompare(y, 'ru');
		if (r !== 0) return r;
	} catch (e) {}
	return x < y ? -1 : 1;
};

// ---------- Логотипы ----------

// Имя файла логотипа без расширения: хэш от uri станции
RadioLibrary.prototype.logoFileBase = function (uri) {
	return 'logo_' + crypto.createHash('md5').update(String(uri)).digest('hex');
};

// Локальный файл логотипа (перебираем расширения) или null
RadioLibrary.prototype.localLogoFile = function (uri) {
	const base = this.logoFileBase(uri);
	for (let i = 0; i < LOGO_EXTS.length; i++) {
		const full = path.join(IMAGES_DIR, base + '.' + LOGO_EXTS[i]);
		try {
			if (fs.existsSync(full)) return full;
		} catch (e) {}
	}
	return null;
};

// Ссылка для albumart в элементах списка или null
RadioLibrary.prototype.volumioLogoUrl = function (uri) {
	const f = this.localLogoFile(uri);
	return f ? '/albumart?sourceicon=music_service/radio-library/images/' + path.basename(f) : null;
};

// ---------- Ручные логотипы ----------

// Список файлов картинок в папке images (по расширению)
RadioLibrary.prototype.imageFiles = function () {
	try {
		const exts = ['.png', '.ico', '.svg', '.jpg', '.jpeg', '.gif'];
		return fs.readdirSync(IMAGES_DIR)
			.filter(function (f) {
				const e = String(f).toLowerCase();
				return exts.some(function (x) { return e.slice(-x.length) === x; });
			})
			.sort();
	} catch (e) {
		return [];
	}
};

// Логотип по коду станции (ключ = encodeId(uri)) или null
RadioLibrary.prototype.logoByEnc = function (enc) {
	const sd = this.loadData();
	const logos = (sd.logos && typeof sd.logos === 'object') ? sd.logos : {};
	const file = logos[String(enc || '')];
	if (!file) return null;
	const clean = String(file).trim().replace(/[^a-zA-Z0-9._-]/g, '');
	if (!clean || clean.indexOf('.') === -1) return null;
	try {
		if (!fs.existsSync(path.join(IMAGES_DIR, clean))) return null;
	} catch (e) {
		return null;
	}
	return '/albumart?sourceicon=music_service/radio-library/images/' + clean;
};

// Сохранение логотипов из настроек: payload { rl_logo_<код>: "имя_файла.png" }
RadioLibrary.prototype.saveLogos = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const sd = self.loadData();
		sd.logos = (sd.logos && typeof sd.logos === 'object') ? sd.logos : {};
		let changed = 0;
		Object.keys(payload || {}).forEach(function (k) {
			if (String(k).indexOf('rl_logo_') !== 0) return;
			const enc = String(k).slice(8);
			if (!enc) return;
			const val = String(self.plainValue(payload[k]) || '').trim();
			const clean = val.replace(/[^a-zA-Z0-9._-]/g, '');
			if (!clean) {
				if (sd.logos[enc]) {
					delete sd.logos[enc];
					changed++;
				}
				return;
			}
			if (sd.logos[enc] !== clean) {
				sd.logos[enc] = clean;
				changed++;
			}
		});
		fs.writeFileSync(STATIONS_FILE, JSON.stringify(sd, null, 2));
		self.logger.info('[radio-library] сохранено привязок логотипов: ' + changed);
		self.toast('success', 'Логотипы сохранены. Обновите список станций (F5)');
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-library] saveLogos: ' + e.stack);
		self.toast('error', 'Ошибка сохранения логотипов');
		defer.reject(e);
	}
	return defer.promise;
};

// ---------- Конфигурация ----------
// ---------- Конфигурация ----------

RadioLibrary.prototype.getUIConfig = function () {
	const self = this;
	const defer = libQ.defer();

	let uiconf;
	try {
		uiconf = JSON.parse(fs.readFileSync(path.join(__dirname, 'UIConfig.json'), 'utf8'));
	} catch (e) {
		uiconf = {
			id: 'radio-library',
			name: 'Мои радио',
			description: 'Категории радиостанций поверх «Мои веб-радио»',
			sections: []
		};
	}

	const data = this.loadData();

	this.getNativeStations().then(function (stations) {
		// Счётчики станций по категориям — единый источник для всех секций
		const counts = {};
		stations.forEach(function (s) {
			const c = self.categoryOf(s.uri, data) || 'unsorted';
			counts[c] = (counts[c] || 0) + 1;
		});

		uiconf.sections = [];

		uiconf.sections.push({
			id: 'radio_library_section_info',
			element: 'section',
			label: 'О плагине',
			icon: 'fa fa-info-circle',
			description: 'Станции хранятся в нативных «Мои веб-радио». Управление категориями — секциями ниже, назначения — в секции «Назначение категорий». После каждой операции зайдите в настройки заново, чтобы увидеть свежие списки.',
			content: [
				{ id: 'radio_library_info_1', type: 'text', element: 'text', label: 'Станций в базе', description: String(stations.length) },
				{ id: 'radio_library_info_2', type: 'text', element: 'text', label: 'Категорий', description: String(data.categories.length) },
				{ id: 'radio_library_info_3', type: 'text', element: 'text', label: 'Список категорий', description: data.categories.map(function (c) { return c.label; }).join(', ') || 'нет' }
			]
		});

		// Секция «Добавить категорию»
		uiconf.sections.push({
			id: 'radio_library_section_add',
			element: 'section',
			label: 'Добавить категорию',
			icon: 'fa fa-plus',
			description: 'Впишите имя и нажмите «Добавить». Чтобы добавить несколько подряд — впишите следующее имя и нажмите снова.',
			content: [{
				id: 'new_cat',
				type: 'text',
				element: 'input',
				label: 'Имя новой категории',
				value: ''
			}],
			onSave: { type: 'controller', endpoint: 'music_service/radio-library', method: 'addCategorySave' },
			saveButton: { label: 'Добавить', data: ['new_cat'] }
		});

		// Секция «Изменить категорию»
		uiconf.sections.push({
			id: 'radio_library_section_rename',
			element: 'section',
			label: 'Изменить название категории',
			icon: 'fa fa-pencil',
			description: 'Выберите категорию, впишите новое имя и нажмите «Изменить».',
			content: [
				{
					id: 'rename_src',
					type: 'select',
					element: 'select',
					label: 'Какую категорию изменить',
					value: { value: '', label: '— выберите —' },
					options: [{ value: '', label: '— выберите —' }].concat(
						data.categories.map(function (c) {
							const n = counts[c.id] || 0;
							return { value: c.id, label: c.label + ' — ' + n + ' ' + self.stationWord(n) };
						})
					)
				},
				{
					id: 'rename_val',
					type: 'text',
					element: 'input',
					label: 'Новое название',
					value: ''
				}
			],
			onSave: { type: 'controller', endpoint: 'music_service/radio-library', method: 'renameCategorySave' },
			saveButton: { label: 'Изменить', data: ['rename_src', 'rename_val'] }
		});

		// Секция «Удалить категорию»
		uiconf.sections.push({
			id: 'radio_library_section_delete',
			element: 'section',
			label: 'Удалить категорию',
			icon: 'fa fa-trash',
			description: 'Выберите категорию и нажмите «Удалить». Удаляются только категории без привязанных станций.',
			content: [{
				id: 'del_cat',
				type: 'select',
				element: 'select',
				label: 'Какую категорию удалить',
				value: { value: '', label: '— выберите —' },
				options: [{ value: '', label: '— выберите —' }].concat(
					data.categories.map(function (c) {
						const n = counts[c.id] || 0;
						return { value: c.id, label: c.label + ' — ' + n + ' ' + self.stationWord(n) };
					})
				)
			}],
			onSave: { type: 'controller', endpoint: 'music_service/radio-library', method: 'deleteCategorySave' },
			saveButton: { label: 'Удалить', data: ['del_cat'] }
		});

		// Секция назначения категорий
		const sec = {
			id: 'radio_library_section_assign',
			element: 'section',
			label: 'Назначение категорий',
			icon: 'fa fa-microphone',
			description: 'Для каждой станции выберите категорию и нажмите «Сохранить».',
			content: [],
			onSave: { type: 'controller', endpoint: 'music_service/radio-library', method: 'saveCategories' },
			saveButton: { label: 'Сохранить', data: [] }
		};

		if (!stations.length) {
			sec.content.push({
				id: 'rl_no_stations',
				type: 'text',
				element: 'text',
				label: 'Внимание',
				description: 'Станций пока нет. Добавьте их в разделе «Мои веб-радио» через «+».'
			});
		} else {
			stations.forEach(function (s) {
				const options = [{ value: 'unsorted', label: 'Без категории' }];
				data.categories.forEach(function (c) {
					options.push({ value: c.id, label: c.label });
				});

				let current = self.categoryOf(s.uri, data) || 'unsorted';
				let knownLabel = 'Без категории';
				options.forEach(function (o) { if (o.value === current) knownLabel = o.label; });
				if (current !== 'unsorted' && knownLabel === 'Без категории') current = 'unsorted';

				const fid = self.encodeId(s.uri);
				sec.content.push({
					id: fid,
					type: 'select',
					element: 'select',
					label: s.name,
					value: { value: current, label: knownLabel },
					options: options
				});
				sec.saveButton.data.push(fid);
			});
		}

		uiconf.sections.push(sec);

		// Секция «Логотипы станций» — выбор файла из папки images
		if (stations.length) {
			const files = self.imageFiles();
			const logoOptions = [{ value: '', label: '— без логотипа —' }].concat(
				files.map(function (f) { return { value: f, label: f }; })
			);
			const logsec = {
				id: 'radio_library_section_logos',
				element: 'section',
				label: 'Логотипы станций',
				icon: 'fa fa-image',
				description: files.length
					? 'Выберите файл из папки images для каждой станции и нажмите «Сохранить». «Без логотипа» — убрать ручной логотип. Из интернета ничего не скачивается.'
					: 'В папке images пока нет картинок. Положите туда файлы (png, ico, svg, jpg, gif) и зайдите в настройки плагина заново.',
				content: [],
				onSave: { type: 'controller', endpoint: 'music_service/radio-library', method: 'saveLogos' },
				saveButton: { label: 'Сохранить', data: [] }
			};
			stations.forEach(function (s) {
				const fid = 'rl_logo_' + self.encodeId(s.uri);
				const cur = String((data.logos && data.logos[fid.slice(8)]) || '');
				let curLabel = '— без логотипа —';
				if (cur) {
					const known = files.filter(function (f) { return f === cur; })[0];
					if (known) {
						curLabel = known;
					} else {
						logoOptions.push({ value: cur, label: cur + ' (файла нет)' });
						curLabel = cur + ' (файла нет)';
					}
				}
				logsec.content.push({
					id: fid,
					type: 'text',
					element: 'select',
					label: s.name,
					value: { value: cur, label: curLabel },
					options: logoOptions
				});
				logsec.saveButton.data.push(fid);
			});
			uiconf.sections.push(logsec);
		}
		defer.resolve(uiconf);
	}).fail(function () {
		defer.resolve(uiconf);
	});

	return defer.promise;
};

// ---------- Методы сохранения ----------

// Добавление категории: payload {new_cat: 'имя'}
RadioLibrary.prototype.addCategorySave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const name = String(self.plainValue(payload.new_cat) || '').trim();
		if (!name) {
			self.toast('info', 'Впишите имя категории и нажмите «Добавить»');
			defer.resolve({});
			return defer.promise;
		}

		const sd = self.loadData();
		if (sd.categories.some(function (c) { return c.label === name; })) {
			self.toast('error', 'Категория «' + name + '» уже есть');
			defer.resolve({});
			return defer.promise;
		}

		const id = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
		self.logger.info('[radio-library] категория добавлена: ' + name);
		sd.categories.push({ id: id, label: name });
		fs.writeFileSync(STATIONS_FILE, JSON.stringify(sd, null, 2));
		self.toast('success', 'Категория «' + name + '» добавлена. Откройте настройки плагина заново, чтобы увидеть её в списках');
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-library] addCategorySave: ' + e.stack);
		self.toast('error', 'Ошибка добавления категории');
		defer.reject(e);
	}
	return defer.promise;
};

// Переименование: payload {rename_src: id, rename_val: 'новое имя'}
RadioLibrary.prototype.renameCategorySave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const src = String(self.plainValue(payload.rename_src) || '').trim();
		const val = String(self.plainValue(payload.rename_val) || '').trim();

		if (!src || !val) {
			self.toast('info', 'Выберите категорию и впишите новое название');
			defer.resolve({});
			return defer.promise;
		}

		const sd = self.loadData();
		const cat = sd.categories.filter(function (c) { return c.id === src; })[0];
		if (!cat) {
			self.toast('error', 'Категория не найдена. Обновите страницу настроек');
			defer.resolve({});
			return defer.promise;
		}
		if (sd.categories.some(function (c) { return c.id !== src && c.label === val; })) {
			self.toast('error', 'Имя «' + val + '» уже занято');
			defer.resolve({});
			return defer.promise;
		}

		self.logger.info('[radio-library] категория переименована: ' + cat.label + ' -> ' + val);
		cat.label = val;
		fs.writeFileSync(STATIONS_FILE, JSON.stringify(sd, null, 2));
		self.toast('success', 'Категория переименована в «' + val + '». Откройте настройки плагина заново');
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-library] renameCategorySave: ' + e.stack);
		self.toast('error', 'Ошибка переименования');
		defer.reject(e);
	}
	return defer.promise;
};

// Удаление: payload {del_cat: id}
RadioLibrary.prototype.deleteCategorySave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const id = String(self.plainValue(payload.del_cat) || '').trim();
		if (!id) {
			self.toast('info', 'Выберите категорию для удаления');
			defer.resolve({});
			return defer.promise;
		}

		const sd = self.loadData();
		const cat = sd.categories.filter(function (c) { return c.id === id; })[0];
		if (!cat) {
			self.toast('info', 'Категория уже удалена. Обновите страницу настроек');
			defer.resolve({});
			return defer.promise;
		}

		self.getNativeStations().then(function (stations) {
			try {
				const used = {};
				stations.forEach(function (s) {
					const c = self.categoryOf(s.uri, sd) || 'unsorted';
					used[c] = (used[c] || 0) + 1;
				});

				if (used[id]) {
					self.toast('info', '«' + cat.label + '» не удалена: ' + used[id] + ' ' + self.stationWord(used[id]) + ' привязано. Сначала переведите их в другую категорию');
					defer.resolve({});
					return;
				}

				// Чистим зависшие назначения на удалённую категорию
				const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
				let cfg = {};
				try {
					cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
				} catch (e) {}
				let cfgChanged = false;
				Object.keys(cfg).forEach(function (k) {
					if (cfg[k] === id) { cfg[k] = 'unsorted'; cfgChanged = true; }
				});
				if (cfgChanged) fs.writeFileSync(f, JSON.stringify(cfg, null, 2));

				if (sd.map) {
					Object.keys(sd.map).forEach(function (k) {
						if (sd.map[k] === id) delete sd.map[k];
					});
				}
				(sd.stations || []).forEach(function (s) {
					if (s.category === id) s.category = '';
				});

				self.logger.info('[radio-library] категория удалена: ' + cat.label);
				sd.categories = sd.categories.filter(function (c) { return c.id !== id; });
				fs.writeFileSync(STATIONS_FILE, JSON.stringify(sd, null, 2));
				self.toast('success', 'Категория «' + cat.label + '» удалена. Откройте настройки плагина заново');
				defer.resolve({});
			} catch (e) {
				self.logger.error('[radio-library] deleteCategorySave: ' + e.stack);
				self.toast('error', 'Ошибка удаления категории');
				defer.reject(e);
			}
		}).fail(function () {
			defer.resolve({});
		});
	} catch (e) {
		this.logger.error('[radio-library] deleteCategorySave: ' + e.stack);
		this.toast('error', 'Ошибка удаления категории');
		defer.reject(e);
	}
	return defer.promise;
};

// Сохранение назначений категорий: payload вида {cat_<hash>: 'categoryId', ...}
RadioLibrary.prototype.saveCategories = function (data) {
	const self = this;
	const defer = libQ.defer();

	try {
		const f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
		let cfg = {};
		try {
			cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
		} catch (e) {}

		let applied = 0;
		Object.keys(data).forEach(function (k) {
			if (String(k).indexOf('cat_') !== 0) return;
			cfg[k] = self.plainValue(data[k]);
			applied++;
		});

		fs.writeFileSync(f, JSON.stringify(cfg, null, 2));
		self.logger.info('[radio-library] сохранено назначений: ' + applied);
		self.toast('success', 'Категории сохранены. Откройте настройки плагина заново, чтобы увидеть счётчики');
		defer.resolve({});
	} catch (e) {
		this.logger.error('[radio-library] saveCategories: ' + e.stack);
		this.toast('error', 'Не удалось сохранить категории');
		defer.reject(e);
	}
	return defer.promise;
};

// ---------- Обзор ----------

RadioLibrary.prototype.defineBrowseSources = function () {
	return {
		name: 'Мои радио',
		uri: ROOT,
		plugin_type: 'music_service',
		plugin_name: 'radio-library',
		albumart: '/albumart?sourceicon=music_service/radio-library/images/albumart.png'
	};
};

RadioLibrary.prototype.handleBrowseUri = function (curUri) {
	if (curUri === ROOT) return this.listRoot();
	if (curUri && curUri.indexOf(ROOT + '/category/') === 0) return this.listCategory(curUri);
	return libQ.reject(new Error('[radio-library] unsupported uri: ' + curUri));
};

// Единый источник правды — нативное хранилище «Мои веб-радио»
RadioLibrary.prototype.getNativeStations = function () {
	const self = this;
	const defer = libQ.defer();
	try {
		self.commandRouter.playListManager.getMyWebRadioContent().then(function (data) {
			defer.resolve(Array.isArray(data) ? data : []);
		}).fail(function (e) {
			self.logger.error('[radio-library] getMyWebRadioContent: ' + e);
			defer.resolve([]);
		});
	} catch (e) {
		defer.resolve([]);
	}
	return defer.promise;
};

// Приоритет назначения: выбор из настроек (config.json), затем stations.json
RadioLibrary.prototype.categoryOf = function (uri, data) {
	const cfg = this.readConfig();
	const v = cfg[this.encodeId(uri)];
	if (v !== undefined && v !== null && v !== '') {
		return v === 'unsorted' ? '' : v;
	}

	if (data.map && data.map[uri]) return data.map[uri];
	const st = (data.stations || []).filter(function (s) { return s.uri === uri; })[0];
	if (st && st.category) return st.category;
	return '';
};

// Одноразовый перенос станций из stations.json в нативное хранилище
RadioLibrary.prototype.migrateSeed = function () {
	const self = this;
	const data = this.loadData();
	const seed = (data.stations || []).filter(function (s) { return s.name && s.uri; });
	if (!seed.length) return libQ.resolve();

	return this.getNativeStations().then(function (native) {
		if (native.length) return libQ.resolve();
		let chain = libQ.resolve();
		seed.forEach(function (s) {
			chain = chain.then(function () {
				return self.commandRouter.playListManager.addToMyWebRadio('webradio', s.name, s.uri);
			});
		});
		self.logger.info('[radio-library] перенесено в «Мои веб-радио»: ' + seed.length);
		return chain;
	}).fail(function () {
		return libQ.resolve();
	});
};

RadioLibrary.prototype.listRoot = function () {
	const self = this;
	return this.getNativeStations().then(function (stations) {
		try {
			const data = self.loadData();
			const counts = {};
			stations.forEach(function (s) {
				const c = self.categoryOf(s.uri, data) || 'unsorted';
				counts[c] = (counts[c] || 0) + 1;
			});
			const cats = data.categories.slice().sort(function (a, b) {
				return self.cmpRu(a.label, b.label);
			});
			const items = cats.map(function (cat) {
				const n = counts[cat.id] || 0;
				return {
					type: 'folder',
					title: cat.label + ' — ' + n + ' ' + self.stationWord(n),
					artist: '',
					album: '',
					icon: 'fa fa-microphone',
					uri: ROOT + '/category/' + cat.id
				};
			});
			items.push({
				type: 'folder',
				title: 'Без категории — ' + (counts.unsorted || 0),
				artist: '',
				album: '',
				icon: 'fa fa-inbox',
				uri: ROOT + '/category/unsorted'
			});
			items.push({
				type: 'folder',
				title: 'Все станции — ' + stations.length,
				artist: '',
				album: '',
				icon: 'fa fa-list',
				uri: ROOT + '/category/all'
			});
			return {
				navigation: {
					prev: { uri: 'music-library' },
					lists: [{ title: 'Мои радио', availableListViews: ['list', 'grid'], items: items }]
				}
			};
		} catch (e) {
			self.logger.error('[radio-library] listRoot: ' + e.stack);
			return { navigation: { prev: { uri: 'music-library' }, lists: [{ title: 'Мои радио', availableListViews: ['list', 'grid'], items: [] }] } };
		}
	});
};

RadioLibrary.prototype.listCategory = function (curUri) {
	const self = this;
	const catId = curUri.split('/').pop();
	return this.getNativeStations().then(function (stations) {
		try {
			const data = self.loadData();
			let cat = null;
			data.categories.forEach(function (c) { if (c.id === catId) cat = c; });

			let list = stations;
			if (catId !== 'all') {
				list = stations.filter(function (s) {
					return (self.categoryOf(s.uri, data) || 'unsorted') === catId;
				});
			}

			list = list.slice().sort(function (a, b) {
				return self.cmpRu(a.name, b.name);
			});

			const items = list.map(function (s) {
				const art = self.logoByEnc(self.encodeId(s.uri)) || self.volumioLogoUrl(s.uri);
				const item = {
					service: 'webradio',
					type: 'mywebradio',
					artist: '',
					album: '',
					title: s.name,
					uri: s.uri,
					albumart: art || undefined
				};
				// Иконку отдаём только станциям без логотипа: в сетке Volumio
				// рисует иконку поверх albumart, что портит вид
				if (!art) item.icon = 'fa fa-microphone';
				return item;
			});


			const title = catId === 'all' ? 'Все станции' : (catId === 'unsorted' ? 'Без категории' : (cat ? cat.label : catId));
			return {
				navigation: {
					prev: { uri: ROOT },
					lists: [{ title: title, availableListViews: ['list', 'grid'], items: items }]
				}
			};
		} catch (e) {
			self.logger.error('[radio-library] listCategory: ' + e.stack);
			return { navigation: { prev: { uri: ROOT }, lists: [{ title: 'Категория', availableListViews: ['list', 'grid'], items: [] }] } };
		}
	});
};

RadioLibrary.prototype.loadData = function () {
	try {
		const data = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8'));
		if (data && Array.isArray(data.categories)) {
			if (!data.map) data.map = {};
			if (!Array.isArray(data.stations)) data.stations = [];
			return data;
		}
	} catch (e) {
		this.logger.error('[radio-library] не удалось прочитать stations.json: ' + e.message);
	}
	return { categories: [], stations: [], map: {} };
};
