self.fetch = async () => {
  throw Error("External source maps are disabled");
};
req("devtools/client/shared/source-map-loader/worker");
