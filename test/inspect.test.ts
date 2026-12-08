import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectVerifyCommand, findProjectRoot, inspectProject, missingDependencies } from '../src/project/inspect.js';
import { makeDotnetProject, makeNodeProject, writeFiles } from './helpers.js';

describe('inspectProject', () => {
  it('profiles a .NET clean-architecture solution', async () => {
    const root = await makeDotnetProject();
    expect(await findProjectRoot(path.join(root, 'src/Demo.Api/Middleware'))).toBe(root);

    const api = await inspectProject(root, { focusDir: path.join(root, 'src/Demo.Api/Middleware'), keywords: ['error'] });
    expect(api.stacks).toContain('dotnet');
    expect(api.dotnet?.sdk).toBe('Microsoft.NET.Sdk.Web');
    expect(api.suggestedNamespace).toBe('Demo.Api.Middleware');
    expect(api.verifyCommand).toBe('dotnet build "src/Demo.Api/Demo.Api.csproj" -nologo -v q');
    expect(api.style.fileScopedNamespaces).toBe(true);
    expect(api.style.primaryConstructors).toBe(true);
    expect(api.style.identifierLanguage).not.toBe('en');
    expect(api.style.logging[0]).toMatch(/ILogger/);
    expect(api.style.errorHandling.join(' ')).toMatch(/BulunamadiHatasi/);
    expect(api.similarFiles.map((f) => f.path)).toContain('src/Demo.Api/Middleware/HataYonetimi.cs');

    const app = await inspectProject(root, { focusDir: path.join(root, 'src/Demo.Application/Http/Retry') });
    expect(app.suggestedNamespace).toBe('Demo.Uygulama.Http.Retry');
    expect(missingDependencies(app, ['nuget:Microsoft.Extensions.Http', 'nuget:Polly'])).toEqual(['nuget:Polly']);
    expect(missingDependencies(api, ['nuget:Microsoft.Extensions.Http'])).toEqual([]);
  });

  it('profiles an Angular app and picks tsc on tsconfig.app.json', async () => {
    const root = await makeNodeProject();
    const profile = await inspectProject(root, { focusDir: path.join(root, 'src/app/core/http') });
    expect(profile.node?.frameworks).toContain('angular');
    expect(profile.node?.moduleType).toBe('esm');
    expect(profile.style.testFrameworks).toContain('vitest');
    expect(profile.style.quotes).toBe('single');
    expect(profile.verifyCommand).toBe('npx tsc --noEmit -p tsconfig.app.json');
    expect(missingDependencies(profile, ['npm:rxjs', 'npm:@angular/common'])).toEqual(['npm:@angular/common']);
  });

  it('lets .patterncraft.yaml override the verification command', async () => {
    const root = await makeNodeProject();
    await writeFiles(root, { '.patterncraft.yaml': 'verify: "npm run -s lint && npm test"\n' });
    expect(await detectVerifyCommand(root, root)).toBe('npm run -s lint && npm test');
  });
});
