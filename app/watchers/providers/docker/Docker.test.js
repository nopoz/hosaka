const { createHash } = require('node:crypto');
const { ValidationError } = require('joi');
const log = require('../../../log');
const prometheusWatcher = require('../../../prometheus/watcher');

jest.mock('../../../event');
jest.mock('../../../log');

const storeContainer = require('../../../store/container');
const { validate: validateContainer } = require('../../../model/container');
const event = require('../../../event');

const Docker = require('./Docker');
const Hub = require('../../../registries/providers/hub/Hub');
const Ecr = require('../../../registries/providers/ecr/Ecr');
const Gcr = require('../../../registries/providers/gcr/Gcr');
const Acr = require('../../../registries/providers/acr/Acr');

const sampleSemver = require('../../samples/semver.json');
const sampleCoercedSemver = require('../../samples/coercedSemver.json');

const sampleMutable = {
    image: {
        tag: { value: 'latest', semver: false },
        digest: { watch: true, value: 'xxx' },
    },
};

let docker;
const hub = new Hub();
const ecr = new Ecr();
const gcr = new Gcr();
const acr = new Acr();

const configurationValid = {
    socket: '/var/run/docker.sock',
    port: 2375,
    watchbydefault: true,
    watchall: false,
    watchevents: true,
    cron: '0 * * * *',
    watchatstart: true,
};


beforeEach(() => {
    jest.resetAllMocks();
    prometheusWatcher.init();
    docker = new Docker();
    docker.name = 'test';
    docker.configuration = configurationValid;
    docker.log = log;
    docker.log.child = () => log;
    hub.getTags = () => (Promise.resolve([]));
    hub.configuration = { url: 'https://registry-1.docker.io' };
});

afterEach(() => {
    docker.deregister();
});

Docker.__set__('getRegistries', () => ({
    acr,
    ecr,
    gcr,
    hub,
}));

Docker.__set__('getWatchContainerGauge', () => ({
    set: () => {
    },
}));

test('validatedConfiguration should initialize when configuration is valid', () => {
    const validatedConfiguration = docker.validateConfiguration(configurationValid);
    expect(validatedConfiguration).toStrictEqual(configurationValid);
});

test('validatedConfiguration should initialize with default values when not provided', () => {
    const validatedConfiguration = docker.validateConfiguration({});
    expect(validatedConfiguration).toStrictEqual(configurationValid);
});

test('validatedConfiguration should failed when configuration is invalid', () => {
    expect(() => {
        docker.validateConfiguration({ watchbydefault: 'xxx' });
    }).toThrowError(ValidationError);
});

test('validatedConfiguration should fail when cron expression is invalid', () => {
    expect(() => {
        docker.validateConfiguration({ cron: 'every hour' });
    }).toThrow('"cron" must be a valid cron expression');
});

test('initWatcher should create a configured DockerApi instance', () => {
    docker.configuration = docker.validateConfiguration(configurationValid);
    docker.initWatcher();
    expect(docker.dockerApi.modem.socketPath).toBe(configurationValid.socket);
});

const getTagCandidatesTestCases = [{
    source: sampleSemver,
    items: ['7.8.9'],
    candidates: ['7.8.9'],
}, {
    source: sampleCoercedSemver,
    items: ['7.8.9'],
    candidates: ['7.8.9'],
}, {
    source: sampleSemver,
    items: [],
    candidates: [],
}, {
    source: {
        ...sampleSemver,
        includeTags: '^\\d+\\.\\d+\\.\\d+$',
    },
    items: ['7.8.9'],
    candidates: ['7.8.9'],
}, {
    source: {
        ...sampleSemver,
        includeTags: '^v\\d+\\.\\d+\\.\\d+$',
    },
    items: ['7.8.9'],
    candidates: [],
}, {
    source: {
        ...sampleSemver,
        excludeTags: '^v\\d+\\.\\d+\\.\\d+$',
    },
    items: ['7.8.9'],
    candidates: ['7.8.9'],
}, {
    source: {
        ...sampleSemver,
        excludeTags: '\\d+\\.\\d+\\.\\d+$',
    },
    items: ['7.8.9'],
    candidates: [],
}, {
    source: sampleSemver,
    items: ['7.8.9', '4.5.6', '1.2.3'],
    candidates: ['7.8.9', '4.5.6'],
}, {
    source: sampleSemver,
    items: ['10.11.12', '7.8.9', '4.5.6', '1.2.3'],
    candidates: ['10.11.12', '7.8.9', '4.5.6'],
}, {
    source: {
        image: {
            tag: {
                value: '1.9.0',
                semver: true,
            },
        },
    },
    items: ['1.10.0', '1.2.3'],
    candidates: ['1.10.0'],
}, {
    // (b) .sig dropped (no include regex). Without the filter '7.8.9.sig'
    // coerces to 7.8.9 and would leak in as a candidate.
    source: sampleSemver,
    items: ['7.8.9', '7.8.9.sig'],
    candidates: ['7.8.9'],
}, {
    // (b) .sig dropped EVEN WITH an include regex that matches it (always-on).
    source: {
        ...sampleSemver,
        includeTags: '7.8.9',
    },
    items: ['7.8.9', '7.8.9.sig'],
    candidates: ['7.8.9'],
}, {
    // (a)+(c) sha-prefixed digest tag dropped (no include regex). Without the
    // filters 'sha256abcdef' coerces to 256.0.0 and would leak in.
    source: sampleSemver,
    items: ['7.8.9', 'sha256abcdef'],
    candidates: ['7.8.9'],
}, {
    // (a) gate off: when an include regex matches a sha tag, the sha-prefix
    // filter is bypassed and the tag survives (it coerces to a real semver).
    // Proves the sha drop is gated on the absence of a user include regex.
    source: {
        ...sampleSemver,
        includeTags: 'sha',
    },
    items: ['sha256abcdef'],
    candidates: ['sha256abcdef'],
}, {
    // (c) prefix propagation: current 'v1.2.3' keeps only 'v'-prefixed tags,
    // so a bare '1.3.0' is rejected and 'v1.3.0' accepted.
    source: {
        image: {
            tag: {
                value: 'v1.2.3',
                semver: true,
            },
        },
    },
    items: ['v1.3.0', '1.3.0'],
    candidates: ['v1.3.0'],
}, {
    // coerced-semver preserved (regression guard for the omitted segment-count
    // filter): current '4.5' still offered 3-segment '7.8.9'.
    source: sampleCoercedSemver,
    items: ['7.8.9', '7.8.9.sig'],
    candidates: ['7.8.9'],
}, {
    // digest-alias preserved (regression guard): alias 'v8.0.0' survives even
    // though prefix propagation would otherwise drop it (current tag 'latest'
    // has no prefix). digest match also skips the greater-semver step.
    source: sampleMutable,
    items: ['latest', 'v8.0.0'],
    imageDigestMap: new Map([['xxx', { tags: ['latest', 'v8.0.0'] }]]),
    candidates: ['v8.0.0'],
}, {
    // mutable tag moved off the running image: its old tags are not targets
    source: sampleMutable,
    items: ['latest', '8.0.0'],
    imageDigestMap: new Map([['xxx', { tags: ['8.0.0'] }]]),
    candidates: [],
}, {
    // semver tag matching its own digest is still offered newer tags
    source: sampleSemver,
    items: ['7.8.9', '4.5.6'],
    imageDigestMap: new Map([['xxx', { tags: ['4.5.6'] }]]),
    candidates: ['7.8.9', '4.5.6'],
}];

test.each(getTagCandidatesTestCases)(
    'getTagCandidates should behave as expected',
    (item) => {
        expect(Docker.__get__('getTagCandidates')(item.source, item.items, docker.log, item.imageDigestMap)).toEqual(item.candidates);
    },
);

test('normalizeContainer should return ecr when applicable', () => {
    expect(Docker.__get__('normalizeContainer')({
        id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
        name: 'homeassistant',
        watcher: 'local',
        includeTags: '^\\d+\\.\\d+.\\d+$',
        image: {
            id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
            registry: {
                url: '123456789.dkr.ecr.eu-west-1.amazonaws.com',
            },
            name: 'test',
            tag: {
                value: '2021.6.4',
                semver: true,
            },
            digest: {
                watch: false,
                repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
            },
            architecture: 'amd64',
            os: 'linux',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '2021.6.5',
        },
    }).image).toStrictEqual({
        id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
        registry: {
            name: 'ecr',
            url: 'https://123456789.dkr.ecr.eu-west-1.amazonaws.com/v2',
        },
        name: 'test',
        tag: {
            value: '2021.6.4',
            semver: true,
        },
        digest: {
            watch: false,
            repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
        },
        architecture: 'amd64',
        os: 'linux',
        created: '2021-06-12T05:33:38.440Z',
    });
});

test('normalizeContainer should return gcr when applicable', () => {
    expect(Docker.__get__('normalizeContainer')({
        id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
        name: 'homeassistant',
        watcher: 'local',
        includeTags: '^\\d+\\.\\d+.\\d+$',
        image: {
            id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
            registry: {
                url: 'us.gcr.io',
            },
            name: 'test',
            tag: {
                value: '2021.6.4',
                semver: true,
            },
            digest: {
                watch: false,
                repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
            },
            architecture: 'amd64',
            os: 'linux',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '2021.6.5',
        },
    }).image).toStrictEqual({
        id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
        registry: {
            name: 'gcr',
            url: 'https://us.gcr.io/v2',
        },
        name: 'test',
        tag: {
            value: '2021.6.4',
            semver: true,
        },
        digest: {
            watch: false,
            repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
        },
        architecture: 'amd64',
        os: 'linux',
        created: '2021-06-12T05:33:38.440Z',
    });
});

test('normalizeContainer should return acr when applicable', () => {
    expect(Docker.__get__('normalizeContainer')({
        id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
        name: 'homeassistant',
        watcher: 'local',
        includeTags: '^\\d+\\.\\d+.\\d+$',
        image: {
            id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
            registry: {
                url: 'test.azurecr.io',
            },
            name: 'test',
            tag: {
                value: '2021.6.4',
                semver: true,
            },
            digest: {
                watch: false,
                repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
            },
            architecture: 'amd64',
            os: 'linux',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '2021.6.5',
        },
    }).image).toStrictEqual({
        id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
        registry: {
            name: 'acr',
            url: 'https://test.azurecr.io/v2',
        },
        name: 'test',
        tag: {
            value: '2021.6.4',
            semver: true,
        },
        digest: {
            watch: false,
            repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
        },
        architecture: 'amd64',
        os: 'linux',
        created: '2021-06-12T05:33:38.440Z',
    });
});

test('normalizeContainer should return original container when no matching provider found', () => {
    expect(Docker.__get__('normalizeContainer')({
        id: '31a61a8305ef1fc9a71fa4f20a68d7ec88b28e32303bbc4a5f192e851165b816',
        name: 'homeassistant',
        watcher: 'local',
        includeTags: '^\\d+\\.\\d+.\\d+$',
        image: {
            id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
            registry: {
                url: 'xxx',
            },
            name: 'test',
            tag: {
                value: '2021.6.4',
                semver: true,
            },
            digest: {
                watch: false,
                repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
            },
            architecture: 'amd64',
            os: 'linux',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: '2021.6.5',
        },
    }).image).toEqual({
        id: 'sha256:d4a6fafb7d4da37495e5c9be3242590be24a87d7edcc4f79761098889c54fca6',
        registry: {
            name: 'unknown',
            url: 'xxx',
        },
        name: 'test',
        tag: {
            value: '2021.6.4',
            semver: true,
        },
        digest: {
            watch: false,
            repo: 'sha256:ca0edc3fb0b4647963629bdfccbb3ccfa352184b45a9b4145832000c2878dd72',
        },
        architecture: 'amd64',
        os: 'linux',
        created: '2021-06-12T05:33:38.440Z',
    });
});

test('findNewVersion should return new image version when found', async () => {
    hub.getTags = () => (['7.8.9']);
    hub.getImageManifestDigest = () => ({ digest: 'sha256:abcdef', version: 2 });
    await expect(docker.findNewVersion(sampleSemver, docker.log)).resolves.toMatchObject({
        tag: '7.8.9',
        digest: 'sha256:abcdef',
    });
});

test('findNewVersion should return same result as current when no image version found', async () => {
    hub.getTags = () => ([]);
    hub.getImageManifestDigest = () => ({ digest: 'sha256:abcdef', version: 2 });
    await expect(docker.findNewVersion(sampleSemver, docker.log)).resolves.toMatchObject({
        tag: '4.5.6',
        digest: 'sha256:abcdef',
    });
});

test('addImageDetailsToContainer should add an image definition to the container', async () => {
    storeContainer.getContainer = () => (undefined);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
        getImage: () => ({
            inspect: () => ({
                Id: 'image-123456789',
                Architecture: 'arch',
                Os: 'os',
                Size: '10',
                Created: '2021-06-12T05:33:38.440Z',
                Names: ['test'],
                RepoDigests: ['test/test@sha256:2256fd5ac3e1079566f65cc9b34dc2b8a1b0e0e1bb393d603f39d0e22debb6ba'],
                Config: {
                    Image: 'sha256:c724d57be8bfda30b526396da9f53adb6f6ef15f7886df17b0a0bb8349f1ad79',
                },
            }),
        }),
    };
    const container = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Labels: {},
    };

    const containerWithImage = await docker.addImageDetailsToContainer(container);
    expect(containerWithImage).toMatchObject({
        id: 'container-123456789',
        name: 'test',
        watcher: 'test',
        image: {
            id: 'image-123456789',
            registry: {},
            name: 'organization/image',
            tag: {
                value: 'version',
                semver: false,
            },
            digest: {
                watch: true,
                repo: 'sha256:2256fd5ac3e1079566f65cc9b34dc2b8a1b0e0e1bb393d603f39d0e22debb6ba',
            },
            architecture: 'arch',
            os: 'os',
            created: '2021-06-12T05:33:38.440Z',
        },
        result: {
            tag: 'version',
        },
    });
});

test('addImageDetailsToContainer captures the OCI source label from container labels', async () => {
    storeContainer.getContainer = () => (undefined);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
        getImage: () => ({
            inspect: () => ({ Id: 'image-123456789', Architecture: 'arch', Os: 'os' }),
        }),
    };
    const container = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Labels: { 'org.opencontainers.image.source': 'https://github.com/org/repo' },
    };
    const containerWithImage = await docker.addImageDetailsToContainer(container);
    expect(containerWithImage.image.source).toEqual('https://github.com/org/repo');
});

test('addImageDetailsToContainer backfills image.source onto an existing cached row', async () => {
    const stored = {
        id: 'container-123456789',
        watcher: 'test',
        status: 'running',
        image: { name: 'organization/image' },
    };
    storeContainer.getContainer = () => (stored);
    let updated;
    storeContainer.updateContainer = (c) => { updated = c; return c; };
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
    };
    const container = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Labels: { 'org.opencontainers.image.source': 'https://github.com/org/repo' },
    };
    const result = await docker.addImageDetailsToContainer(container);
    expect(result.image.source).toEqual('https://github.com/org/repo');
    expect(updated.image.source).toEqual('https://github.com/org/repo');
});

test('addImageDetailsToContainer should support transforms', async () => {
    storeContainer.getContainer = () => (undefined);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
        getImage: () => ({
            inspect: () => ({
                Id: 'image-123456789',
                Architecture: 'arch',
                Os: 'os',
            }),
        }),
    };
    const container = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Labels: {},
    };
    const tagTransform = '^(version)$ => $1-1.0.0';

    const containerWithImage = await docker.addImageDetailsToContainer(
        container,
        undefined, // tagInclude
        undefined, // tagExclude
        tagTransform,
    );
    expect(containerWithImage).toMatchObject({
        image: {
            tag: {
                value: 'version',
                semver: true,
            },
        },
        result: {
            tag: 'version',
        },
    });
});

test('addImageDetailsToContainer should map trigger include/exclude labels', async () => {
    storeContainer.getContainer = () => (undefined);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
        getImage: () => ({
            inspect: () => ({
                Id: 'image-123456789',
                Architecture: 'arch',
                Os: 'os',
            }),
        }),
    };
    const container = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Labels: {},
    };

    const containerWithImage = await docker.addImageDetailsToContainer(
        container,
        undefined, // includeTags
        undefined, // excludeTags
        undefined, // transformTags
        undefined, // linkTemplate
        undefined, // displayName
        undefined, // displayIcon
        'trigger.smtp.main', // triggerInclude
        'trigger.discord.x:minor', // triggerExclude
    );
    expect(containerWithImage).toMatchObject({
        triggerInclude: 'trigger.smtp.main',
        triggerExclude: 'trigger.discord.x:minor',
    });
});

test('watchContainer should return container report when found', async () => {
    storeContainer.getContainer = () => (undefined);
    storeContainer.insertContainer = (container) => (container);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' }, Image: 'image-123456789' }),
        }),
    };
    docker.findNewVersion = () => ({
        tag: '7.8.9',
    });
    hub.getTags = () => (['7.8.9']);
    await expect(docker.watchContainer(sampleSemver)).resolves.toMatchObject({
        changed: true,
        container: {
            result: {
                tag: '7.8.9',
            },
        },
    });
});

test('watchContainer should return container report when no image version found', async () => {
    storeContainer.getContainer = () => (undefined);
    storeContainer.insertContainer = (container) => (container);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' }, Image: 'image-123456789' }),
        }),
    };
    docker.findNewVersion = () => (undefined);
    hub.getTags = () => ([]);
    await expect(docker.watchContainer(sampleSemver)).resolves.toMatchObject({
        changed: true,
        container: {
            result: undefined,
        },
    });
});

test('watchContainer should return container report with error when something bad happens', async () => {
    storeContainer.getContainer = () => (undefined);
    storeContainer.insertContainer = (container) => (container);
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' }, Image: 'image-123456789' }),
        }),
    };
    docker.findNewVersion = () => { throw new Error('Failure!!!'); };
    await expect(docker.watchContainer(sampleSemver)).resolves.toMatchObject({
        container: { error: { message: 'Failure!!!' } },
    });
});

test('watch should return a list of containers with changed', async () => {
    storeContainer.getContainer = () => (undefined);
    storeContainer.insertContainer = (containerWithResult) => (containerWithResult);

    const container1 = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Architecture: 'arch',
        Os: 'os',
        Size: '10',
        Created: '2019-05-20T12:02:06.307Z',
        Labels: {},
        RepoDigests: ['test/test@sha256:2256fd5ac3e1079566f65cc9b34dc2b8a1b0e0e1bb393d603f39d0e22debb6ba'],
        Config: {
            Image: 'sha256:c724d57be8bfda30b526396da9f53adb6f6ef15f7886df17b0a0bb8349f1ad79',
        },
    };
    docker.dockerApi = {
        listContainers: () => ([container1]),
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' }, Image: 'image-123456789' }),
        }),
        getImage: () => ({
            inspect: () => ({
                Architecture: 'arch',
                Os: 'os',
                Created: '2021-06-12T05:33:38.440Z',
                Id: 'image-123456789',
            }),
        }),
    };
    await expect(docker.watch()).resolves.toMatchObject([{
        changed: true,
        container: {
            id: 'container-123456789',
            result: {
                tag: 'version',
            },
        },
    }]);
});

test('watch should log error when watching a container fails', async () => {
    storeContainer.getContainer = () => (undefined);
    storeContainer.insertContainer = (containerWithResult) => (containerWithResult);
    const container1 = {
        Id: 'container-123456789',
        Image: 'organization/image:version',
        Names: ['/test'],
        Architecture: 'arch',
        Os: 'os',
        Size: '10',
        Created: '2019-05-20T12:02:06.307Z',
        Labels: {},
        RepoDigests: ['test/test@sha256:2256fd5ac3e1079566f65cc9b34dc2b8a1b0e0e1bb393d603f39d0e22debb6ba'],
        Config: {
            Image: 'sha256:c724d57be8bfda30b526396da9f53adb6f6ef15f7886df17b0a0bb8349f1ad79',
        },
    };
    docker.dockerApi = {
        listContainers: () => ([container1]),
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' }, Image: 'image-123456789' }),
        }),
        getImage: () => ({
            inspect: () => ({
                Architecture: 'arch',
                Os: 'os',
                Created: '2021-06-12T05:33:38.440Z',
                Id: 'image-123456789',
            }),
        }),
    };

    // Fake conf
    docker.configuration = {
        watchbydefault: true,
    };
    const spylog = jest.spyOn(docker.log, 'warn');
    docker.watchContainer = () => { throw new Error('Failure!!!'); };
    expect(await docker.watch()).toEqual([]);
    expect(spylog).toHaveBeenCalledWith('Error when processing some containers (Failure!!!)');
});

test('watch should log error when an error occurs when listing containers fails', async () => {
    docker.getContainers = () => { throw new Error('Failure!!!'); };
    const spylog = jest.spyOn(docker.log, 'warn');
    expect(await docker.watch()).toEqual([]);
    expect(spylog).toHaveBeenCalledWith('Error when trying to get the list of the containers to watch (Failure!!!)');
});

function failListing(message) {
    docker.dockerApi = {
        listContainers: () => Promise.reject(new Error(message)),
    };
}

test('watch marks the watcher unreachable when listing containers fails', async () => {
    failListing('connect ETIMEDOUT 10.0.0.1:2375');
    expect(docker.getStatus()).toStrictEqual({ reachable: true });
    await docker.watch();
    const { unreachableSince } = docker.getStatus();
    expect(Number.isNaN(Date.parse(unreachableSince))).toBe(false);
    expect(docker.getStatus()).toStrictEqual({
        reachable: false, unreachableSince, error: 'connect ETIMEDOUT 10.0.0.1:2375',
    });
    expect(event.emitWatcherStatus).toHaveBeenCalledTimes(1);
    expect(event.emitWatcherStatus).toHaveBeenCalledWith(docker);
});

test('watch keeps the original unreachableSince and does not re-emit on repeated failures', async () => {
    failListing('first');
    await docker.watch();
    const { unreachableSince } = docker.getStatus();
    failListing('second');
    await docker.watch();
    expect(docker.getStatus()).toStrictEqual({
        reachable: false, unreachableSince, error: 'second',
    });
    expect(event.emitWatcherStatus).toHaveBeenCalledTimes(1);
});

test('watch marks the watcher reachable again once listing succeeds', async () => {
    failListing('down');
    await docker.watch();
    docker.dockerApi = { listContainers: () => Promise.resolve([]) };
    await docker.watch();
    expect(docker.getStatus()).toStrictEqual({ reachable: true });
    expect(event.emitWatcherStatus).toHaveBeenCalledTimes(2);
});

test('watch does not emit a status event while the host stays reachable', async () => {
    docker.dockerApi = { listContainers: () => Promise.resolve([]) };
    await docker.watch();
    await docker.watch();
    expect(docker.getStatus()).toStrictEqual({ reachable: true });
    expect(event.emitWatcherStatus).not.toHaveBeenCalled();
});

test('watch keeps the watcher reachable when one container fails after a successful listing', async () => {
    storeContainer.getContainer = () => (undefined);
    docker.dockerApi = {
        listContainers: () => Promise.resolve([{
            Id: 'container-123456789',
            Image: 'organization/image:version',
            Names: ['/test'],
            Labels: {},
        }]),
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' }, Image: 'image-123456789' }),
        }),
        getImage: () => ({
            inspect: () => Promise.reject(new Error('no such image')),
        }),
    };
    await docker.watch();
    expect(docker.getStatus()).toStrictEqual({ reachable: true });
    expect(event.emitWatcherStatus).not.toHaveBeenCalled();
});

const stubLogger = { info: () => {}, debug: () => {}, warn: () => {} };

test('carryUpdateState should transfer metadata and set success notification on target match', () => {
    const carryUpdateState = Docker.__get__('carryUpdateState');
    const oldRow = { includeTags: '^\\d+$', updateKind: { remoteValue: '2.0.0' } };
    const newLive = { name: 'test', image: { tag: { value: '2.0.0' } } };
    carryUpdateState(oldRow, newLive);
    expect(newLive.includeTags).toEqual('^\\d+$');
    expect(newLive.notification).toEqual(expect.objectContaining({ level: 'success' }));
});

test('carryUpdateState should not set notification when tag does not match target', () => {
    const carryUpdateState = Docker.__get__('carryUpdateState');
    const oldRow = { updateKind: { remoteValue: '2.0.0' } };
    const newLive = { name: 'test', image: { tag: { value: '1.0.0' } } };
    carryUpdateState(oldRow, newLive);
    expect(newLive.notification).toBeUndefined();
});

test('reconcileStore should prune store rows that are no longer live', () => {
    const reconcileStore = Docker.__get__('reconcileStore');
    jest.spyOn(storeContainer, 'getContainers').mockReturnValue([
        { id: '1', name: 'a' },
        { id: '2', name: 'b' },
    ]);
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    reconcileStore('local', [{ id: '1', name: 'a' }], stubLogger);
    expect(spyDelete).toHaveBeenCalledWith('2');
    expect(spyDelete).toHaveBeenCalledTimes(1);
});

test('reconcileStore should carry state forward on recreation then prune old row', () => {
    const reconcileStore = Docker.__get__('reconcileStore');
    jest.spyOn(storeContainer, 'getContainers').mockReturnValue([
        {
            id: 'old', name: 'a', updateKind: { remoteValue: '2.0.0' }, includeTags: 'x',
        },
    ]);
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    const live = { id: 'new', name: 'a', image: { tag: { value: '2.0.0' } } };
    reconcileStore('local', [live], stubLogger);
    expect(spyDelete).toHaveBeenCalledWith('old');
    expect(live.includeTags).toEqual('x');
    expect(live.notification.level).toEqual('success');
});

test('getRegistries should return all registered registries when called', () => {
    expect(Object.keys(Docker.__get__('getRegistries')())).toEqual(['acr', 'ecr', 'gcr', 'hub']);
});

test('getRegistry should return all registered registries when called', () => {
    expect(Docker.__get__('getRegistry')('acr')).toBeDefined();
});

test('getRegistry should return all registered registries when called', () => {
    expect(() => Docker.__get__('getRegistry')('registry_fail')).toThrowError('Unsupported Registry registry_fail');
});

test('mapContainerToContainerReport should not emit event when no update available', () => {
    const containerWithResult = {
        id: 'container-123456789',
        updateAvailable: false,
    };
    storeContainer.getContainer = () => (undefined);
    storeContainer.insertContainer = () => (containerWithResult);
    expect(docker.mapContainerToContainerReport(containerWithResult)).toEqual({
        changed: true,
        container: {
            id: 'container-123456789',
            updateAvailable: false,
        },
    });
});

const containerToWatchTestCases = [{
    label: undefined,
    default: true,
    result: true,
}, {
    label: '',
    default: true,
    result: true,
}, {
    label: 'true',
    default: true,
    result: true,
}, {
    label: 'false',
    default: true,
    result: false,
}, {
    label: undefined,
    default: false,
    result: false,
}, {
    label: '',
    default: false,
    result: false,
}, {
    label: 'true',
    default: false,
    result: true,
}, {
    label: 'false',
    default: false,
    result: false,
}];

test.each(containerToWatchTestCases)(
    'isContainerToWatch should return $result when hosaka.watch label = $label and watchbydefault = $default ',
    (item) => {
        const isContainerToWatch = Docker.__get__('isContainerToWatch');
        expect(isContainerToWatch(item.label, item.default)).toEqual(item.result);
    },
);

const digestToWatchTestCases = [{
    label: undefined,
    semver: false,
    result: true,
}, {
    label: '',
    semver: false,
    result: true,
}, {
    label: 'true',
    semver: false,
    result: true,
}, {
    label: 'false',
    semver: false,
    result: false,
}, {
    label: undefined,
    semver: true,
    result: false,
}, {
    label: '',
    semver: true,
    result: false,
}, {
    label: 'true',
    semver: true,
    result: true,
}, {
    label: 'false',
    semver: true,
    result: false,
}];

test.each(digestToWatchTestCases)(
    'isDigestToWatch should return $result when hosaka.watch label = $label and semver = semver ',
    (item) => {
        const isDigestToWatch = Docker.__get__('isDigestToWatch');
        expect(isDigestToWatch(item.label, item.semver)).toEqual(item.result);
    },
);

// --- manifest pre-filter reorder: shared helpers ---------------------------

// A getImageManifestDigest fake that records every tag it is asked about.
function countingManifest(digestByTag) {
    const counter = { calls: 0, tags: [] };
    const fn = async (image) => {
        counter.calls += 1;
        counter.tags.push(image.tag.value);
        const digest = digestByTag[image.tag.value] || `sha256:${image.tag.value}`;
        return { digest, version: 2 };
    };
    return { fn, counter };
}

function buildDigestWatchContainer(overrides = {}) {
    const imageOverrides = overrides.image || {};
    return {
        id: 'id',
        name: 'name',
        watcher: 'test',
        includeTags: undefined,
        excludeTags: undefined,
        transformTags: undefined,
        ...overrides,
        image: {
            id: 'image-id',
            name: 'organization/image',
            registry: { name: 'hub', url: 'http://registry' },
            tag: { value: '8.0.0', semver: true },
            digest: { watch: true, value: 'xxx', repo: 'yyy' },
            architecture: 'arch',
            os: 'os',
            ...imageOverrides,
        },
    };
}

// Case A: include regex on a semver container. A semver tag never takes the
// alias branch, so result is driven purely by the include regex + semver
// ordering.
test('findNewVersion (case A: include regex) resolves to highest matching tag', async () => {
    const { fn } = countingManifest({});
    hub.getImageManifestDigest = fn;
    hub.getTags = () => (['9.0.0', '8.1.0', '8.0.1', '8.0.0', '7.9.9', 'latest', 'foo.sig']);
    const container = buildDigestWatchContainer({
        includeTags: '^8\\.',
        image: { tag: { value: '8.0.0', semver: true } },
    });
    await expect(docker.findNewVersion(container, docker.log)).resolves.toMatchObject({
        tag: '8.1.0',
        digest: 'sha256:8.1.0',
    });
});

// Case B: non-semver 'latest' whose digest aliases a concrete version tag.
// The alias branch resolves result.tag to the concrete version. This must NOT
// change after the reorder (no regex -> full scan retained).
test('findNewVersion (case B: latest alias) resolves to the aliased version', async () => {
    const { fn } = countingManifest({
        latest: 'sha256:shared',
        '1.2.3': 'sha256:shared',
        '1.2.2': 'sha256:old',
    });
    hub.getImageManifestDigest = fn;
    hub.getTags = () => (['latest', '1.2.3', '1.2.2']);
    const container = buildDigestWatchContainer({
        image: {
            tag: { value: 'latest', semver: false },
            digest: { watch: true, repo: 'yyy' },
        },
    });
    await expect(docker.findNewVersion(container, docker.log)).resolves.toMatchObject({
        tag: '1.2.3',
    });
});

// Case C: plain semver, digest watch, no regex. The common path; guards against
// regression on no-regex containers.
test('findNewVersion (case C: semver no regex) resolves to highest tag', async () => {
    const { fn } = countingManifest({});
    hub.getImageManifestDigest = fn;
    hub.getTags = () => (['7.8.9', '4.5.6', '3.0.0']);
    const container = buildDigestWatchContainer({
        image: { tag: { value: '4.5.6', semver: true }, digest: { watch: true, value: 'xxx', repo: 'yyy' } },
    });
    await expect(docker.findNewVersion(container, docker.log)).resolves.toMatchObject({
        tag: '7.8.9',
        digest: 'sha256:7.8.9',
    });
});

// Efficiency: with an include regex set, the manifest loop must skip tags that
// the regex excludes. Today it manifests every tag; after the reorder it must
// only touch matching tags + the current tag (+ the trailing top-candidate
// digest lookup).
test('findNewVersion (case A) only manifests include-matching tags', async () => {
    const { fn, counter } = countingManifest({});
    hub.getImageManifestDigest = fn;
    hub.getTags = () => (['9.0.0', '8.1.0', '8.0.1', '8.0.0', '7.9.9', 'latest', 'foo.sig']);
    const container = buildDigestWatchContainer({
        includeTags: '^8\\.',
        image: { tag: { value: '8.0.0', semver: true } },
    });

    await docker.findNewVersion(container, docker.log);

    // Non-matching tags must never be manifested.
    expect(counter.tags).not.toContain('9.0.0');
    expect(counter.tags).not.toContain('7.9.9');
    expect(counter.tags).not.toContain('latest');
    expect(counter.tags).not.toContain('foo.sig');
    // Only the three 8.x tags get manifested ('8.1.0' is also re-fetched by the
    // trailing top-candidate digest resolution).
    expect(new Set(counter.tags)).toEqual(new Set(['8.1.0', '8.0.1', '8.0.0']));
});

// Efficiency: excludeTags set without includeTags. Excluded tags are skipped,
// and the current running tag is always kept (needed for the alias digest
// lookup) even though there is no include regex.
test('findNewVersion (exclude only) skips excluded tags but keeps current', async () => {
    const { fn, counter } = countingManifest({});
    hub.getImageManifestDigest = fn;
    hub.getTags = () => (['8.2.0', '8.1.0', '8.0.0', '8.0.0-rc1', '8.1.0-rc2']);
    const container = buildDigestWatchContainer({
        excludeTags: '-rc',
        image: { tag: { value: '8.0.0', semver: true } },
    });

    await docker.findNewVersion(container, docker.log);

    expect(counter.tags).not.toContain('8.0.0-rc1');
    expect(counter.tags).not.toContain('8.1.0-rc2');
    expect(counter.tags).toContain('8.0.0');
    expect(new Set(counter.tags)).toEqual(new Set(['8.2.0', '8.1.0', '8.0.0']));
});

function digestWatchManifest(digestByTag, runningDigest) {
    return async (image, repoDigest) => {
        if (repoDigest) {
            if (runningDigest instanceof Error) {
                throw runningDigest;
            }
            return { digest: runningDigest, version: 2 };
        }
        return { digest: digestByTag[image.tag.value], version: 2 };
    };
}

test('findNewVersion does not manifest signature or attestation tags', async () => {
    const manifested = [];
    hub.getImageManifestDigest = async (image, repoDigest) => {
        if (!repoDigest) {
            manifested.push(image.tag.value);
        }
        if (image.tag.value.startsWith('sha256-') || image.tag.value.endsWith('.sig')) {
            throw new Error('Unexpected error; no manifest found');
        }
        return { digest: 'sha256:same', version: 2 };
    };
    hub.getTags = () => (['latest', '1.2.3', '1.2.3.sig', 'sha256-abc']);
    const container = buildDigestWatchContainer({
        image: { tag: { value: 'latest', semver: false }, digest: { watch: true, repo: 'sha256:repo' } },
    });

    await expect(docker.findNewVersion(container, docker.log)).resolves.toMatchObject({
        tag: '1.2.3',
    });
    expect(manifested).not.toContain('1.2.3.sig');
    expect(manifested).not.toContain('sha256-abc');
});

const digestWatchTestCases = [{
    name: 'mutable tag, up to date, resolves to its version alias',
    tag: { value: 'latest', semver: false },
    digestByTag: { latest: 'sha256:new', '1.2.3': 'sha256:new', '1.2.2': 'sha256:old' },
    running: 'sha256:new',
    result: { tag: '1.2.3', digest: 'sha256:new' },
    updateAvailable: false,
    kind: 'unknown',
}, {
    name: 'mutable tag has moved, old image untagged',
    tag: { value: 'latest', semver: false },
    digestByTag: { latest: 'sha256:new', '1.2.3': 'sha256:new' },
    running: 'sha256:old',
    result: { tag: 'latest', digest: 'sha256:new' },
    updateAvailable: true,
    kind: 'digest',
}, {
    name: 'mutable tag has moved, old image still carries a version tag',
    tag: { value: 'latest', semver: false },
    digestByTag: { latest: 'sha256:new', '1.2.3': 'sha256:new', '1.2.2': 'sha256:old' },
    running: 'sha256:old',
    result: { tag: 'latest', digest: 'sha256:new' },
    updateAvailable: true,
    kind: 'digest',
}, {
    name: 'mutable tag pinned by include regex has moved',
    tag: { value: 'latest', semver: false },
    includeTags: '^latest$',
    digestByTag: { latest: 'sha256:new', '1.2.3': 'sha256:new' },
    running: 'sha256:old',
    result: { tag: 'latest', digest: 'sha256:new' },
    updateAvailable: true,
    kind: 'digest',
}, {
    name: 'semver tag is still offered a newer tag',
    tag: { value: '8.0.0', semver: true },
    digestByTag: { '8.1.0': 'sha256:new', '8.0.0': 'sha256:old' },
    running: 'sha256:old',
    result: { tag: '8.1.0', digest: 'sha256:new' },
    updateAvailable: true,
    kind: 'tag',
}, {
    name: 'newest semver tag was rebuilt',
    tag: { value: '8.0.0', semver: true },
    digestByTag: { '8.0.0': 'sha256:new', '7.9.0': 'sha256:older' },
    running: 'sha256:old',
    result: { tag: '8.0.0', digest: 'sha256:new' },
    updateAvailable: true,
    kind: 'digest',
}, {
    name: 'newest semver tag is unchanged',
    tag: { value: '8.0.0', semver: true },
    digestByTag: { '8.0.0': 'sha256:old', '7.9.0': 'sha256:older' },
    running: 'sha256:old',
    result: { tag: '8.0.0', digest: 'sha256:old' },
    updateAvailable: false,
    kind: 'unknown',
}];

test.each(digestWatchTestCases)(
    'findNewVersion with digest watch: $name',
    async (item) => {
        hub.getImageManifestDigest = digestWatchManifest(item.digestByTag, item.running);
        hub.getTags = () => Object.keys(item.digestByTag);
        const container = buildDigestWatchContainer({
            includeTags: item.includeTags,
            image: { tag: item.tag, digest: { watch: true, repo: 'sha256:repo' } },
        });

        const result = await docker.findNewVersion(container, docker.log);

        expect(result).toMatchObject(item.result);
        expect(container.image.digest.value).toBe(item.running);
        const validated = validateContainer({ ...container, result });
        expect(validated.updateAvailable).toBe(item.updateAvailable);
        expect(validated.updateKind.kind).toBe(item.kind);
    },
);

test('findNewVersion keeps watching when the running image digest cannot be resolved', async () => {
    hub.getImageManifestDigest = digestWatchManifest(
        { latest: 'sha256:new' },
        new Error('manifest unknown'),
    );
    hub.getTags = () => (['latest']);
    const container = buildDigestWatchContainer({
        image: { tag: { value: 'latest', semver: false }, digest: { watch: true, repo: 'sha256:repo' } },
    });

    await expect(docker.findNewVersion(container, docker.log)).resolves.toMatchObject({
        tag: 'latest',
        digest: 'sha256:new',
    });
    expect(container.image.digest.value).toBeUndefined();
    expect(docker.log.warn).toHaveBeenCalledWith(expect.stringContaining('manifest unknown'));
});

describe('watchContainer manifest HEAD fast path', () => {
    const runningId = `sha256:${'1'.repeat(64)}`;
    const other = `sha256:${'b'.repeat(64)}`;
    const repo = 'docker.io/organization/image';
    const endpoint = 'https://registry-1.docker.io/v2';
    const manifestType = 'application/vnd.oci.image.manifest.v1+json';
    const indexType = 'application/vnd.oci.image.index.v1+json';
    const manifestFixture = {
        schemaVersion: 2,
        mediaType: manifestType,
        config: {
            mediaType: 'application/vnd.oci.image.config.v1+json',
            digest: runningId,
            size: 2,
        },
        layers: [],
    };
    const digestOf = (algorithm, value) => (
        `${algorithm}:${createHash(algorithm).update(JSON.stringify(value)).digest('hex')}`
    );
    const local = digestOf('sha256', manifestFixture);
    const sameBytes = digestOf('sha512', manifestFixture);
    const otherBytes = digestOf('sha512', {
        ...manifestFixture,
        annotations: { 'org.opencontainers.image.title': 'another manifest, same config' },
    });
    const headResponse = (digest = local, type = manifestType) => ({
        statusCode: 200,
        headers: { 'docker-content-digest': digest, 'content-type': type },
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    function fixture({
        repoDigests = [`${repo}@${local}`],
        configuredReference = 'organization/image:latest',
        inspectId = runningId,
        inspectError,
        response = headResponse(),
        headError,
        storedRepo = local,
        isSemver = false,
        watch = true,
        registryUrl = endpoint,
    } = {}) {
        const tag = isSemver ? '1.2.3' : 'latest';
        const container = buildDigestWatchContainer({
            includeTags: '^1\\.',
            excludeTags: 'skip',
            image: {
                registry: { name: 'hub', url: registryUrl },
                tag: { value: tag, semver: isSemver },
                digest: { watch, ...(storedRepo ? { repo: storedRepo } : {}) },
            },
        });
        const inspect = jest.fn().mockImplementation(async () => {
            if (inspectError) throw inspectError;
            return { Id: inspectId, RepoDigests: repoDigests };
        });
        docker.dockerApi = {
            getContainer: () => ({
                inspect: async () => ({
                    State: { Status: 'running' },
                    Image: runningId,
                    Config: { Image: configuredReference },
                }),
            }),
            getImage: jest.fn(() => ({ inspect })),
        };
        jest.spyOn(docker, 'mapContainerToContainerReport')
            .mockImplementation((value) => ({ container: validateContainer(value) }));
        const head = jest.spyOn(hub, 'callRegistry').mockImplementation(async () => {
            if (headError) throw headError;
            return response;
        });
        const list = jest.spyOn(hub, 'getTags')
            .mockResolvedValue(['latest', '1.2.3', '1.3.0', '1.4.0-skip', '2.0.0']);
        const manifest = jest.spyOn(hub, 'getImageManifestDigest').mockImplementation(
            digestWatchManifest({
                latest: other,
                '1.2.3': local,
                '1.3.0': other,
            }, local),
        );
        return {
            container, head, list, manifest, inspect,
        };
    }

    test.each([manifestType, indexType])(
        'keeps the configured tag on a matching %s HEAD and makes no registry GETs',
        async (type) => {
            const {
                container, head, list, manifest,
            } = fixture({
                // The first digest belongs to a different repository.
                repoDigests: [`ghcr.io/foreign/image@${other}`, `index.docker.io/organization/image@${local}`],
                response: headResponse(local, type),
            });

            const report = await docker.watchContainer(container);

            expect(docker.dockerApi.getImage).toHaveBeenCalledWith(runningId);
            expect(report.container.result).toEqual({ tag: 'latest' });
            expect(report.container.updateAvailable).toBe(false);
            expect(head).toHaveBeenCalledTimes(1);
            expect(head).toHaveBeenCalledWith(expect.objectContaining({
                method: 'head',
                url: `${endpoint}/organization/image/manifests/latest`,
                resolveWithFullResponse: true,
                headers: { Accept: expect.stringContaining(type) },
            }));
            expect(list).not.toHaveBeenCalled();
            expect(manifest).not.toHaveBeenCalled();
        },
    );

    test('preserves Docker Hub official-image aliases without comparing unrelated registries', async () => {
        const { container, head } = fixture({
            repoDigests: [`nginx@${local}`],
            configuredReference: 'index.docker.io/nginx',
        });
        container.image.name = 'library/nginx';
        const report = await docker.watchContainer(container);

        expect(report.container.result).toEqual({ tag: 'latest' });
        expect(head).toHaveBeenCalledWith(expect.objectContaining({
            url: `${endpoint}/library/nginx/manifests/latest`,
        }));
    });

    test('supports a v2 HEAD response without an optional media-type header', async () => {
        const { container, list } = fixture({
            response: { statusCode: 200, headers: { 'docker-content-digest': local } },
        });
        const report = await docker.watchContainer(container);
        expect(report.container.updateAvailable).toBe(false);
        expect(list).not.toHaveBeenCalled();
    });

    test.each([
        ['a duplicate SHA-256 entry', `${repo}@${local}`],
        ['a foreign SHA-512 entry', `docker.io/other/image@${otherBytes}`],
    ])('still skips GETs with %s', async (_, extraDigest) => {
        const {
            container, head, list, manifest,
        } = fixture({ repoDigests: [extraDigest, `${repo}@${local}`] });

        const report = await docker.watchContainer(container);

        expect(report.container.result).toEqual({ tag: 'latest' });
        expect(report.container.updateAvailable).toBe(false);
        expect(head).toHaveBeenCalledTimes(1);
        expect(list).not.toHaveBeenCalled();
        expect(manifest).not.toHaveBeenCalled();
    });

    test.each([
        ['different HEAD digest', { response: headResponse(other) }, 1],
        ['stale cached RepoDigest', { response: headResponse(other), storedRepo: other }, 0],
        ['same image config ID now has a different repo manifest', { response: headResponse(other), repoDigests: [`${repo}@${other}`] }, 0],
        ['missing digest header', { response: { statusCode: 200, headers: {} } }, 1],
        ['invalid digest header', { response: headResponse('sha256:abc') }, 1],
        ['trailing newline in digest header', { response: headResponse(`${local}\n`) }, 1],
        ['duplicated digest header', { response: headResponse(`${local}, ${local}`) }, 1],
        ['non-manifest content type', { response: headResponse(local, 'text/html') }, 1],
        ['non-200 success status', { response: { ...headResponse(), statusCode: 204 } }, 1],
        ['failed HEAD', { headError: new Error('fixture: timeout') }, 1],
        ['unsupported HEAD', { headError: Object.assign(new Error('fixture: 405'), { statusCode: 405 }) }, 1],
        ['missing recorded RepoDigest', { storedRepo: '' }, 0],
        ['no RepoDigests on running image', { repoDigests: [] }, 0],
        ['invalid running RepoDigest', { repoDigests: [`${repo}@invalid`] }, 0],
        ['only a foreign registry digest', { repoDigests: [`ghcr.io/organization/image@${local}`] }, 0],
        ['only a foreign repository digest', { repoDigests: [`docker.io/other/image@${local}`] }, 0],
        ['repository component that includes a tag', { repoDigests: [`${repo}:latest@${local}`] }, 0],
        ['ambiguous RepoDigests', { repoDigests: [`${repo}@${local}`, `${repo}@${other}`] }, 0],
        ['mixed SHA-256 and SHA-512 of identical manifest bytes', {
            repoDigests: [`${repo}@${local}`, `index.docker.io/organization/image@${sameBytes}`],
        }, 0],
        ['mixed SHA-256 and SHA-512 of different manifests sharing one config', {
            repoDigests: [`${repo}@${otherBytes}`, `${repo}@${local}`],
        }, 0],
        ['a malformed and a valid digest for the same repository', {
            repoDigests: [`${repo}@invalid`, `${repo}@${local}`],
        }, 0],
        ['wrong inspected image ID', { inspectId: other }, 0],
        ['local inspect failed', { inspectError: new Error('fixture: inspect unavailable') }, 0],
        ['different configured repo', { configuredReference: 'docker.io/foreign/image:latest' }, 0],
        ['a digest-pinned configured ref', { configuredReference: `${repo}:latest@${local}` }, 0],
        ['different configured tag', { configuredReference: `${repo}:other` }, 0],
        ['endpoint with a proxy path prefix', { registryUrl: 'https://registry-1.docker.io/mirror/v2' }, 0],
        ['SemVer according to Hosaka', { isSemver: true, configuredReference: `${repo}:1.2.3` }, 0],
        ['Digest-Watching disabled', { watch: false }, 0],
    ])('preserves the full legacy trace for %s', async (_, options, headCalls) => {
        const {
            container, list, manifest, head,
        } = fixture(options);
        const legacy = structuredClone(container);
        legacy.image.id = runningId;
        const expected = await docker.findNewVersion(legacy, docker.log);
        const expectedList = structuredClone(list.mock.calls);
        const expectedManifests = structuredClone(manifest.mock.calls);
        list.mockClear();
        manifest.mockClear();

        const result = await docker.watchContainer(container);
        const expectedValidated = validateContainer({ ...legacy, result: expected });

        expect(result.container.result).toEqual(expected);
        expect(result.container.updateAvailable).toBe(expectedValidated.updateAvailable);
        expect(result.container.updateKind).toEqual(expectedValidated.updateKind);
        expect(list.mock.calls).toEqual(expectedList);
        expect(manifest.mock.calls).toEqual(expectedManifests);
        expect(head).toHaveBeenCalledTimes(headCalls);
    });

    test.each([{ isSemver: true }, { watch: false }])('does not inspect a local RepoDigest for an ineligible watch: %j', async (options) => {
        const { container, inspect, head } = fixture(options);
        await docker.watchContainer(container);
        expect(inspect).not.toHaveBeenCalled();
        expect(head).not.toHaveBeenCalled();
    });
});

function dockerError(message, statusCode) {
    const error = new Error(message);
    if (statusCode) {
        error.statusCode = statusCode;
    }
    return error;
}

const storedRow = {
    id: 'container-123456789',
    name: 'test',
    watcher: 'test',
    status: 'running',
};

test.each([
    ['a network error', dockerError('connect ETIMEDOUT 10.0.0.1:2375')],
    ['an HTTP 500', dockerError('server error', 500)],
])('addImageDetailsToContainer keeps the stored row when inspect fails with %s', async (_, error) => {
    storeContainer.getContainer = () => storedRow;
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => Promise.reject(error),
        }),
    };
    const result = await docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    });
    expect(result).toBe(storedRow);
    expect(spyDelete).not.toHaveBeenCalled();
});

test('addImageDetailsToContainer skips an unknown container when inspect fails transiently', async () => {
    storeContainer.getContainer = () => undefined;
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => Promise.reject(dockerError('socket hang up')),
        }),
    };
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    })).resolves.toBeUndefined();
});

test('addImageDetailsToContainer drops the stored row when the container no longer exists', async () => {
    storeContainer.getContainer = () => storedRow;
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => Promise.reject(dockerError('no such container', 404)),
        }),
    };
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    })).resolves.toBeUndefined();
    expect(spyDelete).toHaveBeenCalledWith('container-123456789');
});

test('addImageDetailsToContainer keeps the stored row when the image cannot be inspected', async () => {
    const erroredRow = { ...storedRow, error: { message: 'previous failure' } };
    storeContainer.getContainer = () => erroredRow;
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    const spyWarn = jest.spyOn(docker.log, 'warn');
    docker.dockerApi = {
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
        getImage: () => ({
            inspect: () => Promise.reject(dockerError('no such image', 404)),
        }),
    };
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    })).resolves.toBe(erroredRow);
    expect(spyDelete).not.toHaveBeenCalled();
    expect(spyWarn).toHaveBeenCalledWith(
        'Unable to inspect image organization/image:version of container container-123456789 (no such image)',
    );
});

test('watch keeps the row of a container whose image cannot be inspected through reconciliation', async () => {
    const badRow = {
        id: 'bad',
        name: 'bad',
        watcher: 'test',
        status: 'running',
        error: { message: 'previous failure' },
        image: {
            id: 'image-bad',
            registry: { name: 'hub' },
            name: 'organization/bad',
            tag: { value: '1.0.0', semver: true },
            digest: { watch: false },
        },
    };
    storeContainer.getContainer = (id) => (id === 'bad' ? badRow : undefined);
    storeContainer.insertContainer = (containerWithResult) => (containerWithResult);
    jest.spyOn(storeContainer, 'getContainers').mockReturnValue([badRow]);
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    const listed = (id, image) => ({
        Id: id,
        Image: image,
        Names: [`/${id}`],
        Labels: {},
        State: 'running',
    });
    docker.dockerApi = {
        listContainers: () => Promise.resolve([
            listed('good', 'organization/good:1.0.0'),
            listed('bad', 'organization/bad:1.0.0'),
        ]),
        getContainer: () => ({
            inspect: () => ({ State: { Status: 'running' } }),
        }),
        getImage: (name) => ({
            inspect: () => (name === 'organization/bad:1.0.0'
                ? Promise.reject(dockerError('no such image', 404))
                : {
                    Id: 'image-good',
                    Architecture: 'arch',
                    Os: 'os',
                    Created: '2021-06-12T05:33:38.440Z',
                    RepoDigests: [],
                }),
        }),
    };
    const reports = await docker.watch();
    expect(reports.map((report) => report.container.id)).toStrictEqual(['good', 'bad']);
    expect(storeContainer.getContainers).toHaveBeenCalledWith({ watcher: 'test' });
    expect(spyDelete).not.toHaveBeenCalled();
});

test.each([
    ['its own row', storedRow, true],
    ["another watcher's row", { ...storedRow, watcher: 'other' }, false],
])('addImageDetailsToContainer drops a container Docker reports as not running, deleting %s only if owned', async (_, row, deleted) => {
    storeContainer.getContainer = () => row;
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => ({ State: { Status: 'exited' } }) }),
    };
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    })).resolves.toBeUndefined();
    expect(spyDelete).toHaveBeenCalledTimes(deleted ? 1 : 0);
});

const otherWatcherRow = { ...storedRow, watcher: 'other' };

test.each([
    ['a transient error', dockerError('socket hang up')],
    ['a 404', dockerError('no such container', 404)],
])('addImageDetailsToContainer never returns or deletes another watcher\'s row on %s', async (_, error) => {
    storeContainer.getContainer = () => otherWatcherRow;
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => Promise.reject(error) }),
    };
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    })).resolves.toBeUndefined();
    expect(spyDelete).not.toHaveBeenCalled();
});

test('addImageDetailsToContainer does not return another watcher\'s row when the image cannot be inspected', async () => {
    storeContainer.getContainer = () => otherWatcherRow;
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => ({ State: { Status: 'running' } }) }),
        getImage: () => ({ inspect: () => Promise.reject(dockerError('no such image', 404)) }),
    };
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    })).resolves.toBeUndefined();
});

test('addImageDetailsToContainer logs a warning when it keeps a row after a failed inspect', async () => {
    storeContainer.getContainer = () => storedRow;
    const spyWarn = jest.spyOn(docker.log, 'warn');
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => Promise.reject(dockerError('socket hang up')) }),
    };
    await docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {},
    });
    expect(spyWarn).toHaveBeenCalledWith(
        'Unable to inspect container container-123456789, keeping its last known state (socket hang up)',
    );
});

test('addImageDetailsToContainer rebuilds a running container whose stored status is stale without deleting its row', async () => {
    storeContainer.getContainer = () => ({ ...storedRow, status: 'exited' });
    const spyDelete = jest.spyOn(storeContainer, 'deleteContainer').mockImplementation(() => {});
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => ({ State: { Status: 'running' } }) }),
        getImage: () => ({
            inspect: () => ({
                Id: 'image-123456789',
                Architecture: 'arch',
                Os: 'os',
                Created: '2021-06-12T05:33:38.440Z',
                RepoDigests: [],
            }),
        }),
    };
    const result = await docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'organization/image:version', Names: ['/test'], Labels: {}, State: 'running',
    });
    expect(result).toMatchObject({ id: 'container-123456789', status: 'running' });
    expect(spyDelete).not.toHaveBeenCalled();
});

test('addImageDetailsToContainer keeps the stored row when the image has no tag to resolve', async () => {
    const erroredRow = { ...storedRow, error: { message: 'previous failure' } };
    storeContainer.getContainer = () => erroredRow;
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => ({ State: { Status: 'running' } }) }),
        getImage: () => ({
            inspect: () => ({
                Id: 'sha256:abc', Architecture: 'arch', Os: 'os', RepoTags: [], RepoDigests: [],
            }),
        }),
    };
    const spyWarn = jest.spyOn(docker.log, 'warn');
    await expect(docker.addImageDetailsToContainer({
        Id: 'container-123456789', Image: 'sha256:abc', Names: ['/test'], Labels: {},
    })).resolves.toBe(erroredRow);
    expect(spyWarn).toHaveBeenCalledWith('Cannot get a reliable tag for image [sha256:abc] (pinned by digest or untagged), so it is not watched');
});

test('addImageDetailsToContainer warns about an image without a reliable tag only once', async () => {
    storeContainer.getContainer = () => undefined;
    const spyWarn = jest.spyOn(docker.log, 'warn');
    const spyDebug = jest.spyOn(docker.log, 'debug');
    const pinned = 'docker.io/valkey/valkey:9@sha256:8e8d64b405ce18f41b8e5ee20aa4687a8ed0022d1298f2ce31cdcf3a76e09411';
    docker.dockerApi = {
        getContainer: () => ({ inspect: () => ({ State: { Status: 'running' } }) }),
        getImage: () => ({
            inspect: () => ({
                Id: 'sha256:abc', Architecture: 'arch', Os: 'os', RepoTags: [], RepoDigests: [],
            }),
        }),
    };
    const container = {
        Id: 'container-123456789', Image: pinned, Names: ['/valkey'], Labels: {}, State: 'running',
    };
    await expect(docker.addImageDetailsToContainer(container)).resolves.toBeUndefined();
    await expect(docker.addImageDetailsToContainer(container)).resolves.toBeUndefined();
    const message = `Cannot get a reliable tag for image [${pinned}] (pinned by digest or untagged), so it is not watched`;
    expect(spyWarn.mock.calls.filter(([m]) => m === message)).toHaveLength(1);
    expect(spyDebug).toHaveBeenCalledWith(message);
});
