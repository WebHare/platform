/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import * as test from "@mod-tollium/js/testframework";
import * as rtetest from "@mod-tollium/js/testframework-rte";
import * as rteapi from '@mod-tollium/web/ui/components/richeditor';

test.runTests(
  [
    "Basic table checks",
    async function () {
      await test.load('/.webhare_testsuite/tests/pages/rte/?editor=structured&toolbarlayout=td-class,p-class/b,i,u/action-properties');

      const driver = new rtetest.RTEDriver;
      driver.setSelection(driver.body.firstChild);

      //outside table, td-class should be disabled
      test.assert(test.qS("select[data-button=td-class]").disabled, "No TD selected, expecting td-class to be disabled");

      /* The table looks something like this:
         +-----------------+
         | mystyle         |
         +--------+--------+
         | normal | normal |
         |        | normal |
         +--------+--------+
      */
      const tables = driver.body.getElementsByTagName('table');
      test.eq(1, tables.length);
      const trs = tables[0].getElementsByTagName('tbody')[0].getElementsByTagName('tr');
      test.eq(2, trs.length);

      let tds = trs[0].getElementsByTagName('td');
      test.eq(1, tds.length);
      let ps = tds[0].getElementsByTagName('p');
      driver.setSelection(ps[0]);

      test.assert(!test.qS("select[data-button=td-class]").disabled, "In table cell, expecting td-class!");
      test.eq("Normal cell", test.qS("select[data-button=td-class]").selectedOptions[0].textContent);

      test.eq(1, ps.length);
      test.eq('mystyle', ps[0].className);

      tds = trs[1].getElementsByTagName('td');
      test.eq(2, tds.length);
      ps = tds[0].getElementsByTagName('p');
      test.eq(1, ps.length);

      driver.setSelection(ps[0]); //select bottomleft cell
      test.eq("Normal cell", test.qS("select[data-button=td-class]").selectedOptions[0].textContent);
      test.eq(3, test.qS("select[data-button=td-class]").options.length);
      test.fill("select[data-button=td-class]", "red");

      test.assert(tds[0].classList.contains("red"));
      test.assert(!tds[0].classList.contains("blue"));


      test.eq('normal', ps[0].className);
      ps = tds[1].getElementsByTagName('p');
      test.eq(2, ps.length);
      test.eq('normal', ps[0].className);

      driver.setSelection(ps[0]); //select bottom right cell
      test.eq("Normal cell", test.qS("select[data-button=td-class]").selectedOptions[0].textContent);

      test.fill("select[data-button=td-class]", "blue");
      test.assert(!tds[1].classList.contains("red"));
      test.assert(tds[1].classList.contains("blue"));

      driver.setSelection(tds[0].querySelector('p')); //select bottomleft cell
      test.eq("Red Cell", test.qS("select[data-button=td-class]").selectedOptions[0].textContent);
      test.assert(tds[0].classList.contains("red"));
      test.assert(!tds[0].classList.contains("blue"));

      test.fill("select[data-button=td-class]", "");
      test.assert(!tds[0].classList.contains("red"));
      test.assert(!tds[0].classList.contains("blue"));

      //Test editing a cell through the properties action
      const cellaction = await driver.executeProperties();
      const targetinfo = rteapi.getTargetInfo(cellaction.detail.actiontarget);

      //inspect the targetinfo
      test.eq("cell", targetinfo.type);
      test.eq(2, targetinfo.numcolumns);
      test.eq(2, targetinfo.numrows);
      test.eq(0, targetinfo.datacell.row);
      test.eq(0, targetinfo.datacell.col);
      test.eq("table", targetinfo.tablestyletag);
      test.eq("", targetinfo.cellstyletag);

      //test updating settings
      targetinfo.datacell.row = 1;
      targetinfo.datacell.col = 1;
      targetinfo.cellstyletag = "red";
      driver.rte.updateTarget(cellaction.detail.actiontarget, targetinfo);

      //reget the bottom left cell
      const secondrow = driver.qS('table > tbody > tr + tr');
      test.assert(secondrow);
      test.eq('TH', secondrow.childNodes[0].nodeName);
      test.eq('TD', secondrow.childNodes[1].nodeName);
      test.assert(secondrow.childNodes[0].classList.contains('red'));

      await test.sleep(1); //need to give RTD time to update the <select>
      test.eq("Red Cell", test.qS("select[data-button=td-class]").selectedOptions[0].textContent);
    },

    {
      name: 'checkresizers',
      test: function () {
        const rte = test.getWin().rte.getEditor();
        const table = rte.getBody().getElementsByTagName('table')[0];
        const driver = new rtetest.RTEDriver;

        // Check if all resizers are present
        let resizers = rte.getBody().parentNode.querySelectorAll('.wh-tableeditor-resize-col');
        test.eq(2, resizers.length, "column resizers");
        resizers = rte.getBody().parentNode.querySelectorAll('.wh-tableeditor-resize-row');
        test.eq(2, resizers.length, "row resizers");
        resizers = rte.getBody().parentNode.querySelectorAll('.wh-tableeditor-resize-table');
        test.eq(2, resizers.length, "table resizers");

        // Check resizer positions
        const coords = table.getBoundingClientRect();
        let el = test.getValidatedElementFromPoint(test.getDoc(), coords.right, coords.top + 5, true);

        test.assert(el, "column and row resizer");
        test.assert(el.classList.contains('wh-tableeditor-resize-col'), "column and row resizer class 1");
        test.assert(el.classList.contains('wh-tableeditor-resize-table'), "column and row resizer class 2");

        el = test.getValidatedElementFromPoint(test.getDoc(), coords.left + driver.qS('table tr+tr th').offsetWidth, coords.top + 10, true);
        test.assert(el, "column resizer rowspanned");
        test.assert(!el.classList.contains('wh-tableeditor-resize-col'), "column resizer rowspanned class 1");
        test.assert(!el.classList.contains('wh-tableeditor-resize-row'), "column resizer rowspanned class 2");
        test.assert(!el.classList.contains('wh-tableeditor-resize-table'), "column resizer rowspanned class 3");

        const tryx = coords.left + driver.qS('table tr+tr th').offsetWidth;
        const tryy = coords.bottom - 10;

        el = test.getValidatedElementFromPoint(test.getDoc(), tryx, tryy, true);
        test.assert(el, "column resizer");
        test.assert(el.classList.contains('wh-tableeditor-resize-col'), "column resizer class 1");
        test.assert(!el.classList.contains('wh-tableeditor-resize-table'), "column resizer class 2");

        el = test.getValidatedElementFromPoint(test.getDoc(), coords.left + 10, coords.top + table.getElementsByTagName('tr')[0].offsetHeight, true);
        test.assert(el, "row resizer");
        test.assert(el.classList.contains('wh-tableeditor-resize-row'), "row resizer class 1");
        test.assert(!el.classList.contains('wh-tableeditor-resize-table'), "row resizer class 2");

        el = test.getValidatedElementFromPoint(test.getDoc(), coords.left + 10, coords.bottom - 2, true);
        test.assert(el, "row and table resizer");

        test.assert(el.classList.contains('wh-tableeditor-resize-row'), "row and table resizer class 1");
        test.assert(el.classList.contains('wh-tableeditor-resize-table'), "row and table resizer class 2");
      }
    },

    {
      name: 'checkstyle',
      test: function () {
        const rte = test.getWin().rte.getEditor();

        // The 'table' style should not be available as a selectable style
        const styles = rte.getAvailableBlockStyles(rte.getSelectionState());
        test.eq(0, styles.filter(style => style.istable).length);
      }
    },

    {
      name: 'refilter table',
      test: function () {
        const rte = test.getWin().rte.getEditor();
        rte.setContentsHTML('<h1 class="heading1">H1</h1>'
          + '<table class="table"><tbody>'
          + '<tr> <td class="red"><p class="normal">EOS</p></td> <td class="blue"><p class="normal">Team </p></td> <td><p class="normal">EOS private pages </p></td> </tr>'
          + '<tr> <td valign="top" width="33%"><p class="normal"> </p><p class="normal"> </p><ul class="unordered" style="margin-bottom: 0;"> <li><a href="x-richdoclink:RL-lnBTa-N_MXn3OmgJWn1P5g">Mission Statement</a></li> <li><a class="ITCTable" href="x-richdoclink:RL-JBJm6G_4uiG2MCK_AncNig" style="margin-top: 0; margin-bottom: 0;">Strategic Plan</a> </li> <li><a href="x-richdoclink:RL-Hg0k03zf3CyLJt04X8FJcw">Who\'s who </a></li> <li><a class="ITCTable" href="x-richdoclink:RL-qcvAUwTbxNNW1v5Sm89a-Q" style="margin-top: 0; margin-bottom: 0;">Internet pages</a></li> <li><a href="x-richdoclink:RL-Yge_CUL0hcDGvjoEhC6WCw">MSc topics EOS 2014/2015</a></li> <li>Posters EOS MSc topics 2015 </li> </ul> <blockquote class="quote" style="margin-top: 0;"> <p class="normal">-<a href="x-richdoclink:RL-QsoeIvbyqCJk_9FWpHEtVg">Methods</a> <br> -<a href="x-richdoclink:RL-wJvgXcyjtTAQYaPdKZ8oMA">Spatial Data Qualit</a>y<br> -<a href="x-richdoclink:RL-bTO0wx6YhU3ttPzhEhzrbg">Image Analysis</a><br> -<a href="x-richdoclink:RL-dRhU2ksUBfNV1Cu-w0h9Ug">Integration of imagery, point clouds and (3D) map data</a><br> -<a href="x-richdoclink:RL-pERBro9D3uz5WexVMfrwkA">Mapping and modeling indoor environments using RGB-D data</a></p> <p class="normal">-<a href="x-richdoclink:RL-cPcYGbGYA1px2vhfJr93jA">Information extraction from Airborne and Mobile Laser Scanner data</a></p> </blockquote><p class="normal"> </p></td> <td valign="top" width="44%"><h2 class="heading2"><b>As of </b> 1 July 2013</h2><p class="normal"> </p><ul class="unordered"> <li>Chair: Prof. Dr. Ir. M.G. <a href="x-richdoclink:RL-gTsQBWJl4JpTRnMZd6zSZw">Vosselman </a></li> <li>Vice chair and Portfolio manager Research: Prof. Dr. Ir. A. <a href="x-richdoclink:RL-9MWCnpkvLj24KK6MYXkT_Q">Stein</a></li> <li>Portfolio manager Education: J.P.G. <a href="x-richdoclink:RL-scfCzYW37BL4OSucbXQPDA">Bakx</a></li> <li>Portfolio manager Capacity Building: Ms. Dr. Ir. W. <a href="x-richdoclink:RL-a-Ww243zTGe49fM7EMWDvg">Bijker </a></li> <li>Management Assistant : Ms. T.K.A. <a href="x-richdoclink:RL-oXnNjmGVSoKydKQv_asmdQ">Brefeld </a></li> </ul> </td> <td valign="top" width="23%"><p class="normal"> </p><p class="normal"> </p><ul class="unordered" style="margin-bottom: 0;"> <li><a href="x-richdoclink:RL-2mvQUwmPnR2JS1NWKXP40w" style="margin-bottom: 0">Minutes</a> and other <a href="x-richdoclink:RL-oYM_WaUo8OP-NXHMMx-B9Q">social</a> information for department members only </li> </ul></td> </tr>'
          + '<tr> <td><p class="normal">1</p>'
          + '<table class="table"><tbody><tr><td><p class="normal">2</p></td><td>3</td><td>4</td></tr></tbody></table>'
          + '<p class="normal">9</p></td></tr>'
          + '</tbody></table>');

        const body = rte.getBody();
        const trs = body.querySelectorAll('tr');
        test.eq(3, trs.length);
        test.eq("wh-rtd__tablecell red", trs[0].querySelectorAll("td")[0].className);
        test.eq("wh-rtd__tablecell blue", trs[0].querySelectorAll("td")[1].className);

        rtetest.testEqHTMLEx(test.getWin(), '<p class="normal">"EOS"</p><p class="normal">"Team"</p><p class="normal">"EOS private pages"</p>', trs[0]);
        rtetest.testEqHTMLEx(test.getWin(), '<p class="normal">"1"</p><p class="normal">"2"</p><p class="mystyle">"3"</p><p class="mystyle">"4"</p><p class="normal">"9"</p>', trs[2]);
      }
    },

    {
      name: 'insertcolumnbefore',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        rte.setCursor(rte.getBody().querySelectorAll('td > p')[1], 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-addcolumn-before'));

        const colgroups = rte.getBody().querySelectorAll('col');
        test.eq(4, colgroups.length);
        test.assert(parseInt(colgroups[1].style.width) < 40); //properly inserted and smallest
      }
    },

    {
      name: 'insertrowafter',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        const extendfromcell = rte.getBody().querySelectorAll('td')[2];
        rte.setCursor(extendfromcell.querySelector('p'), 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-addrow-after'));

        const trs = rte.getBody().querySelectorAll('tr');
        test.eq(4, trs.length);

        //Adding a row should not change our selection
        test.assert(extendfromcell === rte.getSelectionRange().getAncestorElement().closest('td'));

        const newtd = trs[1].cells[2];
        test.eq("", newtd.textContent, "new cell must be empty");
        test.assert(newtd.classList.contains("wh-rtd__tablecell"), 'new cell must be proper');
        test.eq(1, newtd.colSpan);
        test.assert(!newtd.hasAttribute("colspan"), 'no need to explicitly set the colspan attribute');
      }
    },

    {
      name: 'insertrowabove',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        const extendfromcell = rte.getBody().querySelectorAll('tr')[2].cells[0];
        rte.setCursor(extendfromcell.querySelector('p'), 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-addrow-before'));

        const trs = rte.getBody().querySelectorAll('tr');
        const newtd = trs[2].cells[2];
        test.assert(newtd.offsetHeight < 50, "shouldn't have copied height from original row");
      }
    },

    {
      name: 'insertcolumn keeps table within editor',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        const longtext = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua";
        rte.setContentsHTML('<table class="table"><tbody>'
          + `<tr> <td><p class="normal">${longtext}</p></td> <td><p class="normal">${longtext}</p></td> </tr>`
          + `<tr> <td><p class="normal">${longtext}</p></td> <td><p class="normal">${longtext}</p></td> </tr>`
          + '</tbody></table>');

        const getTable = () => rte.getBody().querySelector('table'); //undo/redo may replace the table node
        const getAvailableWidth = () => { //measure like TableEditor._getSizes does
          const table = getTable();
          const tempdiv = table.ownerDocument.createElement("div");
          table.before(tempdiv);
          const width = tempdiv.offsetWidth - (table.offsetLeft - tempdiv.offsetLeft);
          tempdiv.remove();
          return width;
        };
        const availablewidth = getAvailableWidth();
        const initialwidth = getTable().offsetWidth;
        test.assert(initialwidth >= availablewidth - 2, "long content should make the table fill the editor");
        //the table may already stick out a pixel because of its border, but adding columns shouldn't make it any wider
        const maxwidth = Math.max(initialwidth, availablewidth);

        for (const action of ['table-addcolumn-after', 'table-addcolumn-before', 'table-addcolumn-after']) {
          rte.setCursor(rte.getBody().querySelectorAll('td > p')[1], 0);
          await rtetest.runWithUndo(rte, () => rte.executeAction(action));
          test.assert(getTable().offsetWidth <= maxwidth, `table should still fit in the editor after ${action}`);
        }

        const table = getTable();
        const cols = table.querySelectorAll('col');
        test.eq(5, cols.length);
        test.eq(5, table.rows[0].cells.length);
        for (const col of cols)
          test.assert(parseInt(col.style.width) >= 8, "columns should keep a minimum width");
      }
    },

    {
      name: 'insertcolumn keeps column widths of a table that fits',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        rte.setContentsHTML('<table class="table"><tbody>'
          + '<tr> <td><p class="normal">A</p></td> <td><p class="normal">B</p></td> </tr>'
          + '<tr> <td><p class="normal">C</p></td> <td><p class="normal">D</p></td> </tr>'
          + '</tbody></table>');

        const getCellWidths = () => Array.from(rte.getBody().querySelector('table').rows[0].cells).map(cell => cell.offsetWidth);
        const initialwidths = getCellWidths();

        rte.setCursor(rte.getBody().querySelectorAll('td > p')[1], 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-addcolumn-after'));

        const widths = getCellWidths();
        test.eq(3, widths.length);
        test.eq(initialwidths, widths.slice(0, 2), "columns of a table that still fits shouldn't shrink");
      }
    },

    {
      name: 'mergetoright',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        rte.setContentsHTML('<table class="table"><tbody>'
          + '<tr> <td><p class="normal">1</p></td> <td><p class="normal">2</p></td> <td><p class="normal">3</p></td> </tr>'
          + '<tr> <td><p class="normal">4</p></td> <td><p class="normal">5</p></td> <td><p class="normal">6</p></td> </tr>'
          + '<tr> <td><p class="normal">7</p></td> <td><p class="normal">8</p></td> <td><p class="normal">9</p></td> </tr>'
          + '</tbody></table>');

        let tdp = rte.getBody().querySelectorAll('td > p')[4];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-mergeright'));
        test.eq(2, tdp.parentNode.colSpan);
        test.eq('56', tdp.parentNode.textContent);
        test.eq(8, rte.getBody().querySelectorAll('td').length);

        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-splitcols'));
        test.eq(1, tdp.parentNode.colSpan);
        test.eq('56', tdp.parentNode.textContent);
        test.eq(9, rte.getBody().querySelectorAll('td').length);

        tdp = rte.getBody().querySelectorAll('td > p')[0];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-mergeright'));
        test.eq(8, rte.getBody().querySelectorAll('td').length);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-splitcols'));
        test.eq(9, rte.getBody().querySelectorAll('td').length);
        test.eq('12', tdp.parentNode.textContent);
      }
    },

    {
      name: 'mergedown',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        rte.setContentsHTML('<table class="table"><tbody>'
          + '<tr> <td><p class="normal">1</p></td> <td><p class="normal">2</p></td> <td><p class="normal">3</p></td> </tr>'
          + '<tr> <td><p class="normal">4</p></td> <td><p class="normal">5</p></td> <td><p class="normal">6</p></td> </tr>'
          + '<tr> <td><p class="normal">7</p></td> <td><p class="normal">8</p></td> <td><p class="normal">9</p></td> </tr>'
          + '</tbody></table>');

        let tdp = rte.getBody().querySelectorAll('td > p')[4];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-mergedown'));
        test.eq(2, tdp.parentNode.rowSpan);
        test.eq('58', tdp.parentNode.textContent);
        test.eq(8, rte.getBody().querySelectorAll('td').length);

        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-splitrows'));
        test.eq(1, tdp.parentNode.rowSpan);
        test.eq('58', tdp.parentNode.textContent);
        test.eq(9, rte.getBody().querySelectorAll('td').length);

        tdp = rte.getBody().querySelectorAll('td > p')[0];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-mergedown'));
        test.eq(8, rte.getBody().querySelectorAll('td').length);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-splitrows'));
        test.eq(9, rte.getBody().querySelectorAll('td').length);
        test.eq('14', tdp.parentNode.textContent);
      }
    },

    {
      name: 'complicatedsplit',
      test: async function () {
        const rte = test.getWin().rte.getEditor();
        let tdp;

        rte.setContentsHTML('<table class="table"><tbody>'
          + '<tr> <td rowspan="2" colspan="2"><p class="normal">1</p></td>          <td><p class="normal">3</p></td> </tr>'
          + '<tr>                                                                   <td><p class="normal">6</p></td> </tr>'
          + '<tr> <td><p class="normal">7</p></td> <td><p class="normal">8</p></td> <td><p class="normal">9</p></td> </tr>'
          + '</tbody></table>');

        tdp = rte.getBody().querySelectorAll('td > p')[0];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-splitcols'));

        test.eq(1, tdp.parentNode.colSpan);
        test.eq(2, tdp.parentNode.rowSpan);
        test.eq(1, tdp.parentNode.nextSibling.colSpan);
        test.eq(2, tdp.parentNode.nextSibling.rowSpan);
        test.eq('1', tdp.parentNode.textContent);
        test.eq('', tdp.parentNode.nextSibling.textContent);
        test.eq('3', tdp.parentNode.nextSibling.nextSibling.textContent);

        rte.setContentsHTML('<table class="table"><tbody>'
          + '<tr> <td rowspan="2" colspan="2"><p class="normal">1</p></td>          <td><p class="normal">3</p></td> </tr>'
          + '<tr>                                                                   <td><p class="normal">6</p></td> </tr>'
          + '<tr> <td><p class="normal">7</p></td> <td><p class="normal">8</p></td> <td><p class="normal">9</p></td> </tr>'
          + '</tbody></table>');

        tdp = rte.getBody().querySelectorAll('td > p')[0];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-splitrows'));

        const trs = rte.getBody().querySelectorAll('tr');

        test.eq(2, trs[0].firstChild.colSpan);
        test.eq(1, trs[0].firstChild.rowSpan);
        test.eq(2, trs[1].firstChild.colSpan);
        test.eq(1, trs[0].firstChild.rowSpan);
        test.eq('1', trs[0].firstChild.textContent);
        test.eq('', trs[1].firstChild.textContent);
        test.eq('7', trs[2].firstChild.textContent);
      }
    },

    {
      name: 'insertrowwithspans',
      test: async function () {
        const rte = test.getWin().rte.getEditor();

        // In combination with col/rowspans
        rte.setContentsHTML(
          '<table class="table"><tbody>'
          + '<tr> <td            ><p class="normal">0</p></td> <td><p class="normal">1</p></td> <td rowspan="2"><p class="normal">2</p></td> <td            ><p class="normal">3</p></td> </tr>'
          + '<tr> <td colspan="2"><p class="normal">4</p></td>                                                                               <td rowspan="2"><p class="normal">5</p>'
          + '<tr> <td            ><p class="normal">6</p></td> <td><p class="normal">7</p></td> <td            ><p class="normal">8</p></td> </tr>'
          + '</tbody></table>');

        test.eq(
          `td-1-1,td-1-1,td-2-1,td-1-1\n` +
          `td-1-2,` + `td-2-1\n` +
          `td-1-1,td-1-1,td-1-1`,
          Array.from(rte.getBody().querySelectorAll("tr")).map(tr => Array.from(tr.querySelectorAll("td,th")).map(td => `${td.nodeName.toLowerCase()}-${td.rowSpan}-${td.colSpan}`).join(",")).join("\n"));

        const tdp = rte.getBody().querySelectorAll('td > p')[4];
        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-addrow-after'));

        rte.setCursor(tdp, 0);
        await rtetest.runWithUndo(rte, () => rte.executeAction('table-addrow-before'));

        test.eq(
          String(`td-1-1,td-1-1,td-3-1,td-1-1\n` +
            `td-1-2,` + `td-1-1\n` +
            `td-1-2,` + `td-3-1\n` +
            `td-1-2,` + `td-1-1` + `\n` +
            `td-1-1,td-1-1,td-1-1`),
          Array.from(rte.getBody().querySelectorAll("tr")).map(tr => Array.from(tr.querySelectorAll("td,th")).map(td => `${td.nodeName.toLowerCase()}-${td.rowSpan}-${td.colSpan}`).join(",")).join("\n"));
      }
    },

    "Table actions work with the cursor in a list inside a table cell",
    async function () {
      const rte = test.getWin().rte.getEditor();
      rte.setContentsHTML(
        '<table class="table"><tbody>'
        + '<tr><td><p class="normal">1</p></td><td><ul class="unordered"><li>2</li></ul></td></tr>'
        + '<tr><td><p class="normal">3</p></td><td><p class="normal">4</p></td></tr>'
        + '</tbody></table>');

      const li = rte.getBody().querySelector('li');
      rte.setCursor(li, 0);
      test.eq(true, rte.getSelectionState().actionstate["table-addrow-after"].available);

      await rtetest.runWithUndo(rte, () => rte.executeAction('table-addrow-after'));
      test.eq(["1", "2", "", "", "3", "4"], Array.from(rte.getBody().querySelectorAll("td")).map(td => td.textContent));

      rte.setCursor(li, 0);
      await rtetest.runWithUndo(rte, () => rte.executeAction('table-addcolumn-after'));
      test.eq(3, rte.getBody().querySelector("tr").cells.length);
    },

    "Remove the table",
    async function () {
      //select a cell
      const driver = new rtetest.RTEDriver;
      driver.setSelection(driver.qS("td p"));

      const cellaction = await driver.executeProperties();
      driver.rte.updateTarget(cellaction.detail.actiontarget, { removetable: true });

      test.assert(!driver.qS("table"));
    }

  ]);
