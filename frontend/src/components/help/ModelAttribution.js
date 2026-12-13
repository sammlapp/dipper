// Developers, licenses and suggested citations of the models Dipper supports (the models of backend/data/supported_models.json).
// Taken from the Bioacoustics Model Zoo (BMZ) README and class docstrings, and from the packages' own metadata where noted.
// Add a row here when a model is added to supported_models.json.
const MODELS = [
  {
    name: 'BirdNET V2.4', key: 'BirdNET_V2',
    by: 'K. Lisa Yang Center for Conservation Bioacoustics, Cornell Lab of Ornithology, and Chemnitz University of Technology (S. Kahl et al.)',
    license: 'CC BY-NC-SA 4.0 (non-commercial)',
    cite: 'Kahl, S., Wood, C. M., Eibl, M., and Klinck, H. 2021. BirdNET: A deep learning solution for avian diversity monitoring. Ecological Informatics 61: 101236.',
    repo: 'https://github.com/birdnet-team/BirdNET-Analyzer',
  },
  {
    name: 'BirdNET V3.0.1', key: 'BirdNET_V3',
    by: 'Developed by M. Lasseck, M. Eibl, H. Klinck and S. Kahl (Cornell Lab of Ornithology, Chemnitz University of Technology)',
    license: 'Apache 2.0, with the BirdNET acceptable use policy',
    cite: 'Published on Zenodo: zenodo.org/records/24362980',
    repo: 'https://github.com/birdnet-team/BirdNET-Analyzer',
    extra: ['https://github.com/birdnet-team/model-converter/blob/main/ACCEPTABLE_USE.md', 'Acceptable use policy'],
  },
  {
    name: 'Perch', key: 'Perch',
    by: 'Google Research (Bird Vocalization Classifier)',
    license: 'Apache 2.0',
    cite: 'Ghani, B., et al. 2023. Feature embeddings from large-scale acoustic bird classifiers enable few-shot transfer learning. arXiv:2307.06292.',
    repo: 'https://github.com/google-research/perch',
    extra: ['https://www.kaggle.com/models/google/bird-vocalization-classifier', 'Kaggle'],
  },
  {
    name: 'Perch 2 (also the LiteRT and ONNX versions)', key: 'Perch2, Perch2LiteRT, Perch2ONNX',
    by: 'Google Research / Google DeepMind. The LiteRT and ONNX versions are converted copies of the same model',
    license: 'Apache 2.0',
    cite: 'van Merriënboer, B., Dumoulin, V., Hamer, J., Harrell, L., Burns, A., and Denton, T. 2025. Perch 2.0: The Bittern Lesson for Bioacoustics. arXiv:2508.04665.',
    repo: 'https://github.com/google-research/perch',
    extra: ['https://www.kaggle.com/models/google/bird-vocalization-classifier', 'Kaggle'],
  },
  {
    name: 'BirdSet ConvNeXT and EfficientNetB1', key: 'BirdSetConvNeXT, BirdSetEfficientNetB1',
    by: 'DBD research group (BirdSet), trained on Xeno-canto',
    license: 'CC BY-NC-4.0 (non-commercial)',
    cite: 'Rauch, L., et al. 2024. BirdSet: A multi-task benchmark for classification in avian bioacoustics.',
    repo: 'https://github.com/DBD-research-group/BirdSet',
  },
  {
    name: 'HawkEars v1.0.8 (and its low-band version)', key: 'HawkEars, HawkEars_Low_Band',
    by: 'Jan Huus',
    license: 'MIT',
    cite: 'Huus, J., Kelly, K. G., Bayne, E. M., and Knight, E. C. 2025. HawkEars: A regional, high-performance avian acoustic classifier. Ecological Informatics, 103122.',
    repo: 'https://github.com/jhuus/HawkEars1',
  },
  {
    name: 'HawkEars v2.3', key: 'HawkEars2',
    by: 'Jan Huus',
    license: 'MIT',
    cite: 'Huus, J., Kelly, K. G., Bayne, E. M., and Knight, E. C. 2025. HawkEars: A regional, high-performance avian acoustic classifier. Ecological Informatics, 103122.',
    repo: 'https://github.com/jhuus/HawkEars',
  },
  {
    name: 'RIBBIT pulse-rate detector', key: 'ribbit',
    by: 'OpenSoundScape (Lapp, Rhinehart, Kitzes et al.)',
    license: 'MIT (OpenSoundScape)',
    cite: 'Lapp, S., Wu, T., Richards-Zawacki, C., Voyles, J., Rodriguez, K. M., Shamon, H., and Kitzes, J. 2021. Automated detection of frog calls and choruses by pulse repetition rate. Conservation Biology.',
    repo: 'https://github.com/kitzeslab/opensoundscape',
  },
  {
    name: 'CWT peak-sequence detector', key: 'cwt_detector',
    by: 'S. Lapp, J. L. Larkin, H. A. Parker, J. T. Larkin, D. R. Shaffer, C. Tett, D. J. McNeil, C. J. Fiss and J. Kitzes (implemented in OpenSoundScape; developed for Ruffed Grouse drumming)',
    license: 'MIT (OpenSoundScape)',
    cite: 'Lapp, S., Larkin, J. L., Parker, H. A., Larkin, J. T., Shaffer, D. R., Tett, C., McNeil, D. J., Fiss, C. J., and Kitzes, J. 2022. Automated recognition of ruffed grouse drumming in field recordings. Wildlife Society Bulletin.',
    repo: 'https://github.com/kitzeslab/opensoundscape',
  },
  {
    name: 'BirdNET+ GeoModel V4.0 (species filter by location and week)', key: 'BirdNETGeomodel',
    by: 'BirdNET team (S. Kahl, M. Mauermann, M. Lasseck, C. Wood and H. Klinck; Cornell Lab of Ornithology and Chemnitz University of Technology). Not a sound classifier: used to list the species likely at a place and time of year',
    license: 'Model weights CC BY-SA 4.0, which prohibits use for poaching or military purposes (MODEL_LICENSE.txt on the Hugging Face repository); code MIT',
    cite: 'Kahl, S., Mauermann, M., Lasseck, M., Wood, C., and Klinck, H. 2026. Spatiotemporal species occurrence prediction for post-filtering BirdNET acoustic detections. Powered by BirdNET (birdnet.cornell.edu).',
    repo: 'https://github.com/birdnet-team/geomodel',
    extra: ['https://huggingface.co/sammlapp/BirdNET_GeoModel', 'Model files (Hugging Face)'],
  },
];

export function ModelAttributionReference() {
  return (
    <div>
      <p>
        Dipper downloads and runs these models; it does not train or own them. Follow each model's license, and cite the model when you publish results.
        Licenses differ: some models are free for any use, BirdNET V2.4 is for non-commercial use only. The information comes from the
        <a href="https://github.com/kitzeslab/bioacoustics-model-zoo" target="_blank" rel="noreferrer"> Bioacoustics Model Zoo</a> that Dipper uses to load them;
        check the linked source for the current terms. Also cite Dipper's model-loading library: Lapp, S., and Kitzes, J. 2025. Bioacoustics Model Zoo.
      </p>
      <table className="help-table">
        <thead><tr><th>Model</th><th>Developed by</th><th>License</th><th>Citation / source</th></tr></thead>
        <tbody>
          {MODELS.map(m => (
            <tr key={m.key}>
              <td><strong>{m.name}</strong><br /><code>{m.key}</code></td>
              <td>{m.by}</td>
              <td>{m.license}</td>
              <td>
                {m.cite}<br />
                <a href={m.repo} target="_blank" rel="noreferrer">Source repository</a>
                {m.extra && <> · <a href={m.extra[0]} target="_blank" rel="noreferrer">{m.extra[1]}</a></>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Models you trained or fine-tuned yourself are yours; a fine-tuned copy of a model above still carries the license of the model it started from.</p>
    </div>
  );
}
