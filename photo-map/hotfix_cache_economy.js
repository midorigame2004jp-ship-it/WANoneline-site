window.PHOTO_MAP_ECONOMY_CONFIG = {
  profiles: {
    economy: {
      maximumScreenSpaceError: 96,
      dynamicScreenSpaceErrorFactor: 32,
      requestsByServer: 4,
      resolutionScale: 0.75,
      maximumMemoryUsage: 96
    },
    normal: {
      maximumScreenSpaceError: 48,
      dynamicScreenSpaceErrorFactor: 24,
      requestsByServer: 8,
      resolutionScale: 0.9,
      maximumMemoryUsage: 160
    },
    detail: {
      maximumScreenSpaceError: 18,
      dynamicScreenSpaceErrorFactor: 12,
      requestsByServer: 12,
      resolutionScale: 1.0,
      maximumMemoryUsage: 256
    }
  }
};