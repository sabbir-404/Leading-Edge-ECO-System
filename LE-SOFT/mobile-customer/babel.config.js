// babel.config.js
const path = require('path');

const expoDir = path.dirname(require.resolve('expo/package.json'));
const babelPresetExpo = require.resolve('babel-preset-expo', {
    paths: [__dirname, expoDir],
});

module.exports = function (api) {
    api.cache(true);
    return {
        presets: [
            [babelPresetExpo, { jsxImportSource: 'nativewind' }],
            'nativewind/babel',
        ],
    };
};
