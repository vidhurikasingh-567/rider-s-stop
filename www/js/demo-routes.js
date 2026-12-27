// Rider’s Stop: demo saved routes, included with the app to show how saved routes work.
//
// DEMO DATA. Nobody recorded these trips. Each path is a real road route from the public
// Valhalla route service (OpenStreetMap data, 2026-12-27); estSec is that service’s estimate.
// There is no genuine recorded sample, so no recorded travel time is given.
// js/route-ui.js keeps them apart from your own routes (localStorage "ridersStopDemoRoutes").
(function(root){
  const DEMO_ROUTES = [
    {
      "id": "demo-indiranagar-mg-road",
      "name": "Indiranagar → MG Road via Old Airport Road",
      "description": "Sample route along 100 Feet Road, HAL Old Airport Road and MG Road. It goes a different way from the map’s fastest route, so you can see how a saved route compares.",
      "vehicle": "three-wheeler",
      "from": {
        "label": "Indiranagar 100 Feet Road",
        "lat": 12.971902,
        "lng": 77.641245
      },
      "to": {
        "label": "MG Road Metro Station",
        "lat": 12.975448,
        "lng": 77.606887
      },
      "distanceM": 7646,
      "estSec": 1714,
      "poly": "{vvvWy`zasC`tGwM|fJkOrKuHpDwI~Ow`A`B_DzC}CnIuAjHp@~BpApExGd@dFoKtoCeQpgD{J~mAmO|kA{JrhAL~StAxM~I|f@lMtd@vA~HAvFoA`Kgt@vfDkKbr@{DhOat@dzAlEpBmGtIqEbO|@~vBeDlLeoBjt@p_@reA{dAzb@~Wzz@rQj[`KzLci@zGmJpBuC`C{RwIed@a]iEs@_GVwmAn\\inExX{o@~@aGdGuCjNgMdeA{w@~xFosAxeJ{f@p~Cku@ldFWfLqFNJ_K`iAoqH"
    },
    {
      "id": "demo-koramangala-hsr",
      "name": "Koramangala → HSR Layout via Outer Ring Road",
      "description": "Sample two-wheeler route using Sarjapura Road, Outer Ring Road and Mahayogi Vemana Road.",
      "vehicle": "two-wheeler",
      "from": {
        "label": "Sony World Signal, Koramangala",
        "lat": 12.937048,
        "lng": 77.626759
      },
      "to": {
        "label": "BDA Complex, HSR Layout",
        "lat": 12.911432,
        "lng": 77.638898
      },
      "distanceM": 7213,
      "estSec": 1645,
      "poly": "otrtWmw}`sCd{@~jAlgA~tAjStM|fBbm@rtEbsAjyB~q@tnEckN~DvA|GjKfBtG`aAtoHvG_@gZmhCjEy@qHcm@ndDvWyDne@xhAbU{T`_Dyw@_@cnA|j@`z@veBrx@g`@nk@e^v`@s^bXcP|v@{`@vMiEuJ_q@qFen@q@gbAxCm^|m@ucDrIiyCxUkpFxDiO~QwxDqIASaEteG|G~\\~AT{r@"
    },
    {
      "id": "demo-jayanagar-lalbagh",
      "name": "Jayanagar → Lalbagh via R.V. Road",
      "description": "Sample car route using Rashtriya Vidyalaya Road and Elephant Rock Road to Lalbagh’s West Gate.",
      "vehicle": "car",
      "from": {
        "label": "Jayanagar 4th Block",
        "lat": 12.925,
        "lng": 77.583801
      },
      "to": {
        "label": "Lalbagh West Gate",
        "lat": 12.949409,
        "lng": 77.580572
      },
      "distanceM": 4494,
      "estSec": 1188,
      "poly": "oc{sWqzi~rCxRN?mcAodBgAy@xjAcUxJwZdFuYa@e\\qDmc@iLyCcEufGiDyF~IqiEphEa`@zb@}{@xn@gwB~aBoDzHDnMtBrQfm@?EhaAxSMPgaAabBLkIcCsFiGkB}If@qIq@q~CqmHT_aDjAm~Cm@HmDhbABpCq_@"
    }
  ];
  if (typeof module === "object" && module.exports) module.exports = DEMO_ROUTES;
  else root.RS_DEMO_ROUTES = DEMO_ROUTES;
})(typeof self !== "undefined" ? self : this);
