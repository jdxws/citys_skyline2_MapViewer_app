// Only read manifest metadata here. Unlisted data in legacy snapshots is
// unknown and should never become a zero count or a claim of missing data.
export function snapshotDetails(manifest) {
  const m = manifest || {}
  const files = m.files || {}, supplemental = m.supplemental || {}
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null
  const objects = files['Network_Centerline.json']?.objects
  const roads = objects && typeof objects === 'object' && Object.keys(objects).length
    ? Object.entries(objects).filter(([kind]) => kind.split(',').some(s => s.trim() === 'Road'))
    : null
  const parsed = typeof m.preparedAt === 'string' ? Date.parse(m.preparedAt) : NaN
  return {
    id: typeof m.datasetId === 'string' ? m.datasetId : '',
    source: typeof m.sourceDatasetId === 'string' ? m.sourceDatasetId : '',
    lite: m.archiveProfile === 'lite-v1',
    time: Number.isFinite(parsed) ? new Date(parsed) : null,
    buildings: count(files['Building_Boundary.json']?.features),
    roads: roads && roads.every(([,n]) => count(n) !== null)
      ? count(roads.reduce((total,[,n]) => total + n, 0)) : null,
    routes: count(files['Route_Centerline.json']?.features),
    pois: count(files['POI_Location.json']?.features),
    layers: {
      water: !!m.rasters?.water,
      terrain: !!supplemental.terrain?.file,
      heights: !!supplemental.buildingHeights?.file,
      traffic: !!supplemental.roadTraffic?.file,
      turns: !!supplemental.roadTurns?.file,
      statistics: !!supplemental.cityStatistics?.file,
      economy: !!supplemental.economy?.file,
      boundaries: !!files['Network_Boundary.json']?.features
    }
  }
}

export function installSnapshot({ register, context }, { el, t }) {
  register('info', () => t('快照','Info','정보'), box => {
    const version = document.querySelector('meta[name="atlas-version"]')?.content?.replace('-beta',' Beta') || ''
    const brand = el('div','at-identity')
    const icon = el('img')
    icon.src = './export/atlas-icon.png'
    icon.alt = ''
    brand.append(icon, el('strong',null,'SKYLENS Atlas'), el('small',null,version && 'v' + version))
    const details = el('div','at-facts')
    box.append(brand, details)
    const data = snapshotDetails(context.manifest)
    const heading = data.lite ? t('轻量版','Lite','경량판') : t('完整版','Full snapshot','전체 스냅샷')
    details.replaceChildren(el('h3',null,heading))
    if (data.time) details.append(el('div',null,t('生成于 ','Created ','생성일 ') + data.time.toLocaleString(document.documentElement.lang || undefined)))
    if (data.id) details.append(el('div',null,'ID  ' + data.id))
    if (data.lite && data.source) details.append(el('div',null,t('原快照 ','Source ID ','원본 ID ') + data.source))
    const counts = el('dl','at-counts')
    for (const [value, name] of [
      [data.buildings,t('建筑','Buildings','건물')],
      [data.roads,t('道路','Roads','도로')],
      [data.pois,t('兴趣点','POIs','관심 지점')],
      [data.routes,t('线路','Routes','노선')]
    ]) {
      if (value === null) continue
      const tile = el('div')
      tile.append(el('dt',null,name),el('dd',null,value.toLocaleString()))
      counts.append(tile)
    }
    if (counts.childElementCount) details.append(counts)
    const labels = {
      water:t('水域','Water','수역'), terrain:t('高程','Elevation','고도'),
      heights:t('建筑高度','Building heights','건물 높이'),
      boundaries:t('道路边界','Road outlines','도로 경계'),
      traffic:t('路段拥堵','Traffic','교통량'), turns:t('路口转向','Turns','회전 제한'),
      statistics:t('城市统计','City statistics','도시 통계'), economy:t('分区经济','District economy','지구 경제')
    }
    details.append(el('h3',null,t('清单中列出的数据','Listed in the manifest','데이터 목록')))
    const chips = el('ul','at-layers')
    for (const [key,label] of Object.entries(labels)) {
      if (data.layers[key]) chips.append(el('li',null,label))
    }
    if (chips.childElementCount) details.append(chips)
    else details.append(el('p',null,t('快照中没有这部分记录。','No extra data listed.','추가 데이터 기록이 없습니다.')))
    details.append(el('p','at-footnote', data.lite
      ? t('轻量版保留基础地图。要查看高程、等高线和精细道路边界，请导入含这些数据的完整版。',
          'For elevation, contours and detailed road outlines, import a full snapshot containing those layers.',
          '고도, 등고선 및 상세 도로 경계를 보려면 해당 데이터가 있는 전체 버전을 가져오세요.')
      : t('旧版快照可能只列出部分数据。趋势图仅显示已有历史记录的指标。',
          'Older snapshots may list fewer layers. Trends require recorded history.',
          '이전 스냅샷은 일부 정보가 없을 수 있습니다. 추세는 기록이 있을 때만 표시됩니다.')))
  })
}
