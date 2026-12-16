// The SDK experiment accepts only a model selection from the project.
export function selectModel({global,project},allowed) {
  if (Object.keys(project).some(key=>key!=='model'))
    throw Error('connection_not_approved');
  const explicit=Object.hasOwn(project,'model');
  const name=explicit ? project.model : global.model;
  if (!allowed.includes(name)) throw Error('model_not_approved');
  return {name,source:explicit ? 'project' : 'global'};
}
